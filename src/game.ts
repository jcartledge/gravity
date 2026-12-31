import * as THREE from 'three';
import type { Body, CoreFight, Hole, SocketRing } from './body';
import { Satellites } from './satellites';
import { Routes } from './routes';
import { TubeHazards } from './tubehazards';
import { Strikes, type Strike } from './strikes';
import { Lattice } from './lattice';
import { Audio, type Pos } from './audio';
import { setupSoundPanel } from './soundpanel';
import { Music, type TrackName } from './music';
import { Motif } from './motif';
import { Bombs } from './bombs';
import { TransferFx } from './transferfx';
import { Blasts } from './blasts';
import { CFG } from './config';
import { Particles } from './fx';
import { Hud } from './hud';
import { Radio } from './radio';
import { type Controls, Input } from './input';
import { setupTouch } from './touch';
import { setupMouse } from './mouse';
import { setupGamepad } from './gamepad';
import { Autopilot, type DemoView } from './autopilot';
import { toggleFullscreen } from './fullscreen';
import type { Marker, ProgressRow } from './hud';
import { EnemyField } from './enemies';
import { bulletMesh, disposeWire, missileMesh, ringMesh, rockMesh, shipMesh, wire } from './meshes';
import { Loadout, type Mod, PICKUP_INFO, type PickupKind, type PickupMesh, Pickups, pickupMesh, pickupToken, posePickup, poseToken } from './powerups';
import { Radar } from './radar';
import { WarpTunnel } from './warptunnel';
import { Announcer } from './vectortext';
import { buildSlide, pointOn, radiusAt, wallDir, wallPoint, type Slide } from './slide';
import { spinRings } from './rings';
import { Rail, newFrame } from './rail';
import { type Link, type Structure, StructureSystem, windowAxis, HOLE_R, guardMaster, SPECS } from './structures';
import { createWorld } from './world';
import { damp, moveAlong, orient, orthonormalize, randomUnit, tangentToward, turn } from './sphere';

type Mode = 'surface' | 'transit';

/**
 * What's happening to you, one thing at a time. Anything but playing is watched from out of body, near-frozen;
 * `left` counts down its `len` in real seconds.
 */
type PlayerState =
  | { kind: 'playing' }
  /** Lost a ship: the camera floats up, then springs back into the next one. */
  | { kind: 'shipLost'; left: number; len: number }
  /** Out of ships: floats away and holds there until a key's pressed. */
  | { kind: 'gameOver'; left: number; len: number; t: number; at: number; prompted: boolean }
  /** Stage clear: floats away, then the game starts over. */
  | { kind: 'won'; left: number; len: number };

/** Weapon mods carried by every shot. */
interface ShotMods {
  pierce: number; // enemies it can pass through
  hits: Set<unknown>; // already hit (for pierce)
  blast: number; // splash radius, 0 = none
  seek: number; // homing turn rate, 0 = none
}

interface SurfaceBullet extends ShotMods {
  kind: 'surface';
  body: Body;
  u: THREE.Vector3;
  f: THREE.Vector3;
  alt: number;
  speed: number;
  life: number;
  mesh: THREE.Mesh;
}
interface FreeBullet extends ShotMods {
  kind: 'free';
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  mesh: THREE.Mesh;
  /** In the slide, shots ride the tube (distance, angle round it, height off the wall) so they follow its bends. */
  tube?: { d: number; th: number; h: number; vd: number; vth: number };
}
type Bullet = SurfaceBullet | FreeBullet;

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
  /** In the slide: angle round the tube and height off the wall. */
  at?: { th: number; h: number };
}

interface Transit {
  /** A warp between worlds, a drop through a hole in a shell, or the slide home from Crown. */
  kind: 'warp' | 'hole' | 'slide';
  /** The reverse whoosh into the capture has started. */
  swelled?: boolean;
  rail: Rail;
  from: Body;
  target: Body;
  /** Distance over which speed eases and the corridor opens and closes at each end. */
  ramp: number;
  /** Strafing room in the corridor (none down a hole). */
  strafe: number;
  /** Set-pieces at distances along the rail, in order; each fires once as you pass it. */
  events?: { at: number; fn: () => void }[];
  dist: number;
  speed: number;
  startSpeed: number;
  endSpeed: number;
  ox: number;
  oy: number;
  vx: number;
  vy: number;
  /** On the slide's wall: angle round the tube, height off the wall, and their rates. */
  wall?: { th: number; h: number; vth: number; vh: number };
  /** The slide's turrets and barriers. */
  haz?: TubeHazards;
  rocks: Rock[];
  rings: Ring[];
  tunnels: WarpTunnel[];
  slide?: Slide;
  /** Powerups floating in the slide: fly through to take. */
  pods?: { pos: THREE.Vector3; kind: PickupKind; mesh: THREE.Object3D; pm: PickupMesh; age: number; taken: boolean; at?: { d: number; th: number; h: number } }[];
}

const WHITE_TEXT = new THREE.Color(0xffffff);
const COL = {
  ship: new THREE.Color(0x66ffff),
  hurt: new THREE.Color(0xff3050),
  spark: new THREE.Color(0xffa040),
  rock: new THREE.Color(0xff6a3c),
  ring: new THREE.Color(0xffff66),
  bullet: new THREE.Color(0xfff6a0),
  blast: new THREE.Color(0xffa030),
  bomb: new THREE.Color(0xffe066),
};

const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();
const tmp3 = new THREE.Vector3();
const tmpC = new THREE.Color();
/** A point or direction, from anywhere. */
type Vec = { x: number; y: number; z: number };
const tmpA = new THREE.Vector3();
const sysN = new THREE.Vector3();
const sysC = new THREE.Vector3();
const sysAt = new THREE.Vector3();
const sysHead = new THREE.Vector3();
const WHITE_C = new THREE.Color(0xffffff);

/** Bombs in each of a hollow's bomb drops. */
const HOLLOW_BOMBS = 2;

/** The autopilot's intent as the AUTO tag shows it: goals only (manoeuvres like evading show plain AUTO). */
function autoGoal(intent: string): string {
  const to = intent.split('→')[1]?.trim() ?? '';
  if (intent.startsWith('bombing key')) return `bomb key → ${to}`;
  if (intent.startsWith('breaking shield')) return `guards → ${to}`;
  if (intent.startsWith('route') || intent.startsWith('burn')) return `gate → ${to}`;
  if (intent === 'attacking anchor') return 'anchors';
  if (intent.startsWith('lattice')) return 'lattice';
  if (intent === 'fighting wave') return 'wave';
  if (intent === 'bombing master key') return 'master key';
  if (intent === 'final gate') return 'final gate';
  if (intent === 'bombing hatch') return 'hatch';
  if (intent.startsWith('diving') || intent.startsWith('out')) return to;
  if (intent === 'raiding depot') return 'depot';
  if (intent === 'hunting carrier') return 'powerups';
  if (intent === 'waiting on bombs') return 'bombs';
  return '';
}

// Pods sit on a ring round the ship: spread across the front half (one dead ahead, two at the
// sides, more filling between), seek across the back (one dead astern, two at the rear quarters),
// pierce over the ship and blast under it, each a V. `follow` is how fast they ease after their slots.
/** Radio words: weapon names, and numbers for levels and bomb counts. */
const MOD_NAME: Record<Mod, string> = { spread: 'Spread', seek: 'Seek', blast: 'Blast', pierce: 'Pierce' };
const NUMBER = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

const POD = { bright: 0.6, size: 0.4, front: 1.9, back: 1.7, frontArc: 90, backArc: 45, v: 1.5, vArc: 40, vBack: 0.4, follow: 5 };
/** Bearings (degrees off the nose) for n pods spread evenly across ±arc, centred on `centre`. */
function podBearings(n: number, centre: number, arc: number): number[] {
  if (n === 1) return [centre];
  return Array.from({ length: n }, (_, i) => centre - arc + (2 * arc * i) / (n - 1));
}
interface Pod { kind: Mod; mesh: THREE.Group; pos: THREE.Vector3; off: THREE.Vector3; cd: number; age: number }

export class Game {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private input = new Input();
  private autopilot = new Autopilot();
  /** Autopilot: takes over after a few seconds with no input; any input hands control back. */
  private demo = false;
  private idle = 0;
  private lastInput = performance.now();
  private railRight = new THREE.Vector3();
  private get ctl(): Controls { return this.demo ? this.autopilot : this.input; }
  private hud = new Hud();
  private particles = new Particles();

  private bodies: Body[];
  private current: Body;
  /** The trip in progress, if you're on one; otherwise you're on `current`. */
  private transit: Transit | null = null;
  private get mode(): Mode { return this.transit ? 'transit' : 'surface'; }
  /** The world you're on, or the one you're being taken to. */
  private get bound() { return this.transit?.target ?? this.current; }

  // ship state (surface frame) + render frame
  private shipMesh = shipMesh();
  /** The powerups you carry, flying with you as pods (each fires its own weapon). */
  private pods: Pod[] = [];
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
  private lives: number = CFG.ship.lives;
  private state: PlayerState = { kind: 'playing' };
  /** The game's lost or won: nothing new should start until the next one. */
  private get ended() { return this.over || this.state.kind === 'won'; }
  /** The game's lost. */
  private get over() { return this.state.kind === 'gameOver'; }
  /** Flying free on a world: not on a rail, and not being turned over onto the core. */
  private get flying() { return this.mode === 'surface' && this.phase !== 'flip'; }
  /** You have a ship to fly: the game isn't over and you're not out of body after losing one. */
  private get alive() { return this.state.kind === 'playing'; }
  /** Something touching you now would cost you. */
  private get canBeHurt() { return this.invuln <= 0 && this.alive; }

  /** Seconds after game over before a key continues (so the key you were mashing doesn't skip it). */
  private static readonly CONTINUE_AFTER = 2;
  /** Life for text that stays up until it's cleared. */
  private static readonly HOLD = 1e6;
  private invuln = 0;

  private bullets: Bullet[] = [];
  private fireCd = 0;
  private charge = 0;
  /** Where the gate pulling you is (for the lead-up sound's pan). */
  private pullAt = new THREE.Vector3();
  private wasTransit = false;
  private musicReset = false;
  private score = 0;

  private beacon = new THREE.Group();
  private camOffset = new THREE.Vector3(0, 3, 9);
  private camUp = new THREE.Vector3(0, 1, 0);
  private camBlend = 0;
  /** Top-down camera (surface only) instead of the follow cam; `topBlend` eases between them. */
  private topDown = (() => { try { return localStorage.getItem('gravity.cam') === 'top'; } catch { return false; } })();
  private topBlend = 0;
  private blasts!: Blasts;
  /** Juice: camera shake amplitude, slow-motion timer, extra bloom (read by main.ts). */
  private shake = 0;
  /** Shudder: a slower, longer rumble than shake, with roll; the planet quakes along with it. */
  private rumble = 0;
  private rumbleT = 0;
  private slowmo = 0;
  /** This frame's unscaled dt, for HUD effects that shouldn't crawl in slow motion. */
  private realDt = 0;
  /** Out of body after losing a ship: how long it lasts, and the spring back at the end of it (real seconds). */
  private static readonly GHOST = 4.9;
  private static readonly GHOST_RETURN = 0.75;
  bloomBoost = 0;
  private tfx: TransferFx;
  /** Extra FOV punched in by a set-piece; eases back out. */
  private fovKick = 0;
  /** Set-piece beats scheduled in game time. */
  private beats: { t: number; fn: () => void }[] = [];
  /** Crown's final gate, once the ring is cleared (on the pole, floating at the top of the band). */
  private finalGate: { axis: THREE.Vector3; alt: number; r: number; hoop: THREE.Group; glow: THREE.Sprite } | null = null;
  /** The fight inside Kettle, and where it's up to. */
  private fight: CoreFight | null = null;
  /** The Core's boss, once you've landed on the core. */
  private lattice: Lattice | null = null;
  private phase: 'off' | 'anchors' | 'flip' | 'core' | 'dying' = 'off';
  private strikes = new Strikes(this.scene);
  readonly audio = new Audio();
  private radio = new Radio(this.audio);
  /** Music starts with the sound, on the first tap. */
  music: Music | null = null;
  private motif: Motif | null = null;
  private energy = 0;
  /** Quick kills in a row pitch up: count, and when the last landed. */
  private combo = 0;
  private comboAt = 0;
  private gateStreak = 0;
  private strikeCd = 0;
  /** The turn-over onto the core: seconds in, and the distance from the centre it started at. */
  private flipT = 0;
  private flipFrom = 0;
  private hitTint = 0;
  /** Hits, for the screen's jolt (main.ts): 1 for hull damage, more for the hit that breaks the hull, less when a weapon takes it. */
  onHullHit: ((power: number) => void) | null = null;
  /** Eased hull condition, 0..1, driving the ship's fade. */
  private shipCond = 1;
  /** Chameleon: the ship takes on the colour of the world it's on, or the one it's warping to. */
  private shipHue = new THREE.Color(0x66ffff);
  /** Warp gates over open windows: world centre, the window axis, and the parts to animate. */
  /** `wake`: seconds until it's fully open, and can take you. */
  private gates: { link: Link; axis: THREE.Vector3; center: THREE.Vector3; alt: number; r: number; wake: number; hoop: THREE.Group; glow: THREE.Sprite }[] = [];
  private routeGlows: { mats: (THREE.Material & { opacity: number })[]; base: number[]; flare: THREE.Sprite }[] = [];
  private glowTex = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const x = c.getContext('2d')!;
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.3, 'rgba(255,255,255,0.35)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  })();
  /** A satellite per locked route, orbiting its world; opened, they gather over Crown. */
  private satellites = new Satellites(this.scene);
  private routes = new Routes(this.scene);
  private shipEdge = (this.shipMesh.children[1] as THREE.LineSegments).material as THREE.LineBasicMaterial;
  private shipFill = (this.shipMesh.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial;
  /** Soft halo that shows the cloak: strongest on a healthy hull, gone as damage fills the ship in. */
  /** The ship's shadow on the ground below: sharp and dark when low, wider and fainter as you climb. */
  private shadow = Game.shadowMesh();
  /** How far ahead the shadow falls per unit of height (the light's slope from behind). */
  private static readonly SHADOW_LEAD = 0.3;
  private static shadowMesh() {
    const tri = (k: number) => [0, 0, -2.2 * k, -1.6 * k, 0, 0.9 * k, 1.6 * k, 0, 0.9 * k];
    const g = new THREE.Group();
    // A core and a looser penumbra round it.
    for (const [k, o] of [[1, 1.5], [1.4, 0.6]]) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(tri(k), 3));
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      m.userData.o = o;
      m.renderOrder = 5;
      g.add(m);
    }
    return g;
  }
  private shipHalo = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0 }));
  private lastWin: string = 'none';
  /** Which worlds' structures are drawn, as `name>name`: only where you are (and where you're headed). */
  private shownKey = '';
  /** Time spent stranded (no bombs, a key standing, nothing to get bombs from). */
  private stranded = 0;
  private frame = newFrame();
  private field: EnemyField;
  private structs: StructureSystem;
  private bombSys: Bombs;
  readonly radar = new Radar();
  private bombs: number = CFG.bomb.start;
  private bombCd = 0;
  private loadout = new Loadout();
  private pickups: Pickups;
  private seekCd = 0;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(CFG.camera.fov, aspect, 0.1, Game.FAR);

    this.bodies = [];
    this.current = this.loadWorld();
    this.alt = 0;
    this.placeAtStart();

    this.shipHalo.scale.setScalar(4);
    this.shipMesh.add(this.shipHalo);
    // Exhaust and sparks draw after the shadow (renderOrder 5), so it never darkens them.
    this.particles.points.renderOrder = 7;
    this.scene.add(this.shipMesh, this.shadow, this.particles.points, this.beacon);
    this.buildBeacon();
    this.field = new EnemyField(this.scene, this.particles, {
      score: (n, at) => {
        this.score += n;
        // Every kill and hit floats its score up from where it happened. (Bullets cancelled by a blast are too small to call out.)
        if (n >= 50) this.hud.callout(`+${n}`, at, { small: true });
      },
      hurt: () => this.hurt(),
      killed: (kind, at, carry) => {
        this.drop(kind, at, carry);
        // A hollow's powerups are a stock: each carrier killed uses one up for good.
        if (carry && this.current.prizes > 0) this.field.prizes = --this.current.prizes;
        const now = performance.now();
        this.combo = now - this.comboAt < 700 ? this.combo + 1 : 0;
        this.comboAt = now;
        this.audio.kill(kind.startsWith('splitter') && kind !== 'splitter' ? 0.1 : kind === 'spinner' || kind === 'splitter' || kind === 'minelayer' ? 0.35 : 0.15, this.combo, this.at(at));
      },
      fired: (at, orb, vel) => this.audio.enemyShot(orb, this.at(at, 1, vel)),
      struck: (at, vel) => this.audio.tick(this.at(at, 1, vel)),
      wave: (ev, n, at, color, fast) => this.onWave(ev, n, at, color, fast),
    }, this.camera);
    this.field.bullets.onBurst = (at) => this.audio.orbBurst(this.at(at));
    this.audio.place = (src, k, vel) => this.placeOf(src, k, vel);
    // Callouts are pinned in the world: project them through the camera each frame.
    this.hud.project = (p) => {
      this.camera.updateMatrixWorld();
      const v = tmpA.set(p.x, p.y, p.z).applyMatrix4(this.camera.matrixWorldInverse);
      const on = v.z < -0.5;
      v.applyMatrix4(this.camera.projectionMatrix);
      return { x: (v.x * 0.5 + 0.5) * innerWidth, y: (0.5 - v.y * 0.5) * innerHeight, on };
    };
    this.audio.onStart = () => {
      this.music = new Music(this.audio);
      this.music.over(this.motif = new Motif(this.music));
    };
    this.radio.onLine = (sec) => this.music?.duck(0.35, sec);
    // Comms crush as the hull goes: clean at full, rough at critical, worst as it breaches.
    this.radio.damage = () => 1 - this.hull / CFG.ship.hull;
    setupSoundPanel(this.audio, {
      get: () => this.topDown,
      toggle: () => {
        this.topDown = !this.topDown;
        try { localStorage.setItem('gravity.cam', this.topDown ? 'top' : 'follow'); } catch { /* private mode */ }
      },
    });
    this.enterField(this.current);
    this.pickups = new Pickups(this.scene, this.particles, this.camera);
    this.shouts = new Announcer(this.scene);
    this.structs = new StructureSystem(this.particles, {
      destroyed: (s, at) => this.onStructureDestroyed(s, at),
      shieldDown: (key) => this.onShieldDown(key),
      damaged: (s) => {
        if (s.kind === 'master') this.onMasterHit(s);
        if (s.kind === 'anchor') this.bossStruck(this.current.worldPos(s.u, s.height * 0.6, new THREE.Vector3()), 1 - s.hp / SPECS.anchor.hp, false);
      },
      shieldHit: (key, at, n, k) => this.onShieldHit(key, at, n, k),
    });
    this.bombSys = new Bombs(this.scene, this.particles);
    this.blasts = new Blasts(this.scene);
    this.tfx = new TransferFx(this.scene, this.particles);
    this.radar.setBody(this.current);
    setupTouch(this.input);
    setupMouse(this.input);
    setupGamepad(this.input);
    this.input.onPad = (text) => this.hud.banner(text, 2.5, { small: true });
    this.input.onPress = (code) => {
      this.lastInput = performance.now();
      // Game over: any key (or tap, click, button) starts again, once the wreck's had a moment.
      if (this.state.kind === 'gameOver' && performance.now() - this.state.at > Game.CONTINUE_AFTER * 1000) {
        this.setDemo(false);
        this.reset();
        return;
      }
      if (code === 'KeyF') toggleFullscreen();
      if (code === 'KeyR') this.reset(); // start a fresh game
      this.setDemo(false);
    };
    // Pause: P (or the Pause key), start on a pad, or the pause button on a touch screen (soundpanel.ts).
    addEventListener('keydown', (e) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'KeyP' || e.code === 'Pause') this.togglePause();
    });
    addEventListener('gravity:pause', () => this.togglePause());
    // Autopilot: O, or select on a pad. Flying takes control back, as ever.
    addEventListener('keydown', (e) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (e.code === 'KeyO') this.toggleAutopilot();
    });
    addEventListener('gravity:autopilot', () => this.toggleAutopilot());
    // Test jumps: Shift+C, Crown with every route open; Shift+S, straight into the slide.
    addEventListener('keydown', (e) => {
      if (!e.shiftKey) return;
      if (e.code === 'KeyC') this.debugJump(false);
      if (e.code === 'KeyS') this.debugJump(true);
      if (e.code === 'KeyK') this.debugFight(false);
      if (e.code === 'KeyJ') this.debugFight(true);
    });
    // Test jumps: 1–6 drop you onto Kettle, Halo, Mire, the Hollow, Vane, Crown; 7 the slide, 8 the
    // Crucible (the fight), 9 the core; 0 on the core breaks the Lattice's current stage. With Shift, the
    // same jumps fully loaded: weapons to the cap, full hull and bombs.
    addEventListener('keydown', (e) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.shiftKey && /^Digit[1-9]$/.test(e.code)) {
        this.debugKey(e.code);
        if (!this.ended) this.loadUp();
        return;
      }
      if (e.shiftKey) return;
      this.debugKey(e.code);
    });
    // On a phone: triple-tap the planet name (top left) to jump to the fight inside Kettle; again, for its
    // second phase. Or load the page with #kettle / #core.
    let taps: number[] = [];
    addEventListener('touchstart', (e) => {
      const t = e.changedTouches[0];
      if (!t || t.clientX > 160 || t.clientY > 80) return;
      const now = performance.now();
      taps = [...taps.filter((x) => now - x < 900), now];
      if (taps.length < 3) return;
      taps = [];
      if (this.phase === 'off') this.debugFight(false);
      else if (this.phase === 'anchors') {
        for (const a of this.fight!.anchors) if (a.alive) this.structs.kill(this.fight!.chamber, a);
      } else if (this.phase === 'core') this.lattice?.skipStage();
    }, { capture: true, passive: true });
    if (location.hash === '#kettle') this.debugFight(false);
    if (location.hash === '#core') this.debugFight(true);
    this.headline(this.current.name, this.current.color);
  }

  /** Live view of the ship for enemies (getters so altitude is never stale). */
  private playerView = (() => {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const g = this;
    return {
      get u() { return g.u; }, get f() { return g.f; }, get speed() { return g.speed; },
      get alt() { return g.alt; }, get pos() { return g.pos; }, get hurt() { return g.hull < CFG.ship.hull; },
      need: (m: Mod) => g.loadout.need(m), get dry() { return g.loadout.dry > 0; },
    };
  })();

  /** Read-only snapshot of the world for the autopilot (getters, so it's always live). */
  private demoView: DemoView = (() => {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const g = this;
    return {
      get mode() { return g.mode; },
      get body() { return g.current; },
      get u() { return g.u; },
      get f() { return g.f; },
      get alt() { return g.alt; },
      get pos() { return g.pos; },
      get speed() { return g.speed; },
      get enemies() { return g.field.enemies; },
      get enemyBullets() { return g.field.bullets.list; },
      get pickups() { return g.pickups.list; },
      get waveBombs() { return g.bombStarved(); },
      get gates() { return g.gates; },
      get wavePay() { return g.loadout.dry > 0 ? 0 : g.field.waves.pay; },
      wants: (k) => k === 'hull' ? g.hull < CFG.ship.hull : k === 'bomb' ? g.bombs < CFG.bomb.max : g.loadout.need(k) > 0,
      get bombs() { return g.bombs; },
      get mods() { return g.loadout.stack.length; },
      get bombImpact() { return g.bombSys.impact; },
      get hazards() {
        // (On the core, the Lattice says how to get out of the way: see boss.)
        return g.strikes.list.filter((x) => x.body === g.current && x.body !== g.fight?.core);
      },
      get boss() {
        const L = g.lattice;
        if (!L || g.mode !== 'surface' || L.stage >= 3) return null;
        return { u: L.u, target: L.openTarget(g.pos, g.f), evade: L.evade({ u: g.u, f: g.f }) };
      },
      get launch() { return g.launchState(); },
      get transit() {
        const tr = g.transit;
        if (!tr) return null;
        let goal: { ahead: number; th: number; h: number; pod: boolean } | null = null;
        if (tr.wall) {
          // The next thing worth flying through: a powerup in reach before any ring.
          for (const o of tr.pods ?? []) if (!o.taken && o.at && o.at.d > tr.dist && o.at.d < tr.dist + 330 && (!goal || o.at.d < tr.dist + goal.ahead)) goal = { ahead: o.at.d - tr.dist, th: o.at.th, h: o.at.h, pod: true };
          if (!goal) for (const o of tr.rings) if (!o.passed && o.at && o.dist > tr.dist && (!goal || o.dist < tr.dist + goal.ahead)) goal = { ahead: o.dist - tr.dist, th: o.at.th, h: o.at.h, pod: false };
        }
        const wall = tr.wall && tr.haz ? { th: tr.wall.th, h: tr.wall.h, goal, barrier: tr.haz.nextBarrier(tr.dist, tr.speed) } : null;
        // On the slide, sideways and up are the ship's own (it rides round the wall).
        if (wall) return { pos: g.pos, tan: g.frame.tan, up: g.up, right: g.dvRight.crossVectors(g.frame.tan, g.up).normalize(), rocks: tr.rocks, rings: tr.rings, wall };
        return { pos: g.pos, tan: g.frame.tan, up: g.frame.up, right: g.railRight, rocks: tr.rocks, rings: tr.rings, wall };
      },
    };
  })();

  /** Paused: the main loop stops calling update (the frame holds); effects go quiet, the music muffled. */
  paused = false;
  private idleAtPause = 0;
  /** 0 running .. 1 fully paused, eased so time slows to a stop and picks back up. */
  private pauseK = 0;
  private static readonly PAUSE_EASE = 0.9;

  private matFrame = 0;
  private resting = new Set<THREE.Object3D>();
  /**
   * Before each render, in place of the renderer's own pass over the scene's matrices. Every world is in
   * the scene all the time, thousands of objects, but only the world you're on (its shell or hollow, or one
   * you're closing on) changes in ways you can see frame to frame. The rest update on every third frame, staggered so the work spreads
   * out. Nothing in the game reads their matrices: it all works from positions.
   */
  settleMatrices() {
    const f = this.matFrame++;
    const cam = this.camera.position;
    this.scene.matrixWorldAutoUpdate = false;
    this.resting.clear();
    const c = this.current;
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      const near = b === c || b === c.shell || b === c.interior || cam.distanceToSquared(b.center) < (b.radius * 2.5) ** 2;
      if (!near && (f + i) % 3 !== 0) this.resting.add(b.group);
    }
    // The scene itself never moves, so each child can start from it as it stands.
    for (const c of this.scene.children) if (!this.resting.has(c)) c.updateMatrixWorld();
  }

  /** The frame step: game time slowed by the pause ease, and nothing at all once fully paused. */
  tick(dt: number) {
    this.pauseK = THREE.MathUtils.clamp(this.pauseK + (this.paused ? dt : -dt) / Game.PAUSE_EASE, 0, 1);
    this.pauseT = this.pauseK > 0 ? this.pauseT + dt : 0;
    const eased = THREE.MathUtils.smoothstep(this.pauseK, 0, 1);
    const scale = 1 - eased;
    if (scale > 0.001) this.update(dt * scale);
    // Fully paused: the world holds, but the camera still drifts out of body.
    else this.updateCamera(0);
    this.shouts.update(dt * scale, this.camera, eased < 0.05);
  }
  /** Real seconds since the pause began (for the camera's drift). */
  private pauseT = 0;

  /**
   * System view, while paused: the camera pulls right out of the world to look straight down on the whole
   * system, every world at its size and place, and drifts slowly there.
   */
  private static readonly SYS_FOV = 50;
  /** The camera's far plane, close in (the system view reaches further when it needs to). */
  private static readonly FAR = 5000;
  /** The worlds to frame: the outer ones (worlds nested inside another are hidden in it anyway). */
  private sysWorlds: Body[] = [];
  private fovBase = -1;
  /** 0 normal camera .. 1 right out in the system view: paused, or (much slower) once the game's over. */
  private sysWeight() {
    const over = this.state.kind === 'gameOver' ? THREE.MathUtils.smootherstep(this.state.t, Game.OVER_HOLD, Game.OVER_HOLD + Game.OVER_OUT) : 0;
    return Math.max(over, THREE.MathUtils.smoothstep(this.pauseK, 0, 1));
  }
  /** Game over: the shot holds over the wreck this long, then takes this long to move right out to the system view (real seconds). */
  private static readonly OVER_HOLD = 2.5;
  private static readonly OVER_OUT = 7;
  togglePause() {
    if (this.over) return;
    this.paused = !this.paused;
    const now = performance.now();
    // Time spent paused doesn't count as idle, so the autopilot doesn't take over on resume.
    if (this.paused) this.idleAtPause = now - this.lastInput;
    else this.lastInput = now - this.idleAtPause;
    this.audio.hold(this.paused);
    const shade = document.getElementById('paused')!;
    if (this.paused && document.body.classList.contains('touch')) shade.querySelector('.sub')!.textContent = 'tap ▶ to resume';
    shade.classList.toggle('on', this.paused);
    document.getElementById('hud')!.classList.toggle('paused', this.paused);
  }

  private toggleAutopilot() {
    if (this.paused || this.over) return;
    this.setDemo(!this.demo);
  }

  private setDemo(on: boolean) {
    if (on === this.demo) return;
    if (on && !this.demo) this.autopilot.takeOver();
    this.demo = on;
    this.input.autopilot = on;
    // A stick left deflected when you walked away shouldn't yank the ship when you come back.
    if (on) this.input.resetMouse();
    this.lastInput = performance.now();
    this.hud.autopilot(on ? '' : null);
  }

  // ---------------------------------------------------------------- loop

  update(dt: number) {
    // Idle on the wall clock, not game time: frame-time caps and slow-mo must not delay the autopilot.
    const now = performance.now();
    // The warp is on rails: sitting back in it isn't idling, so the timer starts over when you arrive.
    if (this.input.active || this.mode === 'transit') this.lastInput = now;
    this.idle = (now - this.lastInput) / 1000;
    if (this.demo && this.input.active) this.setDemo(false);
    this.realDt = dt;
    // Juice decays in real time; slow-mo eases back to full speed.
    this.shake *= Math.exp(-5 * dt);
    this.rumble *= Math.exp(-1.8 * dt);
    for (const b of this.bodies) if (b.rings) spinRings(b.rings, dt);
    this.showStructures();
    // A world's shell turns to glass while you're inside it (or on your way through), so the rest of the
    // system stays in view from the hollow.
    const tr = this.transit;
    const within = (b: Body) => this.current === b || (!!tr && (tr.target === b || tr.from === b));
    const nested = (b: Body | null): boolean => !!b && (within(b) || nested(b.interior));
    for (const b of this.bodies) {
      if (b.interior) b.setSolid(!nested(b.interior));
      const core = b.userData.core as THREE.Object3D | undefined;
      if (core) {
        core.rotation.y += dt * 0.15;
        core.scale.setScalar(1 + 0.04 * Math.sin(this.rumbleT * 1.3));
      }
    }
    this.rumbleT += dt;
    this.bloomBoost *= Math.exp(-4 * dt);
    this.slowmo = Math.max(0, this.slowmo - dt);
    dt *= THREE.MathUtils.lerp(1, 0.25, Math.min(1, this.slowmo / 0.5));
    const st = this.state;
    if (st.kind !== 'playing') {
      st.left = Math.max(0, st.left - this.realDt);
      // Near-frozen while out of body; time snaps back up during the return (never, once the game's ended).
      const back = st.kind === 'shipLost' ? 1 - Math.min(1, st.left / Game.GHOST_RETURN) : 0;
      if (st.kind === 'shipLost' && st.left <= 0) this.state = { kind: 'playing' };
      dt *= THREE.MathUtils.lerp(0.04, 1, back * back);
      // Losing a ship isn't idling: the autopilot timer starts over once you're back in control.
      if (!this.demo) this.lastInput = performance.now();
    }
    if (!this.demo && this.idle > CFG.autopilotIdle) this.setDemo(true);
    if (this.demo) {
      this.autopilot.update(dt, this.demoView);
      this.hud.autopilot(autoGoal(this.autopilot.intent));
    }
    this.fireCd -= dt;
    this.seekCd -= dt;
    this.invuln -= dt;
    if (this.mode === 'surface') this.loadout.dry = Math.max(0, this.loadout.dry - dt);

    for (let i = this.beats.length - 1; i >= 0; i--) {
      const bt = this.beats[i];
      bt.t -= dt;
      if (bt.t <= 0) { this.beats.splice(i, 1); bt.fn(); }
    }
    if (this.state.kind === 'won') {
      this.invuln = 1;
      // (Up by the next frame.)
      if (this.state.left <= this.realDt) this.reset();
    }

    if (this.state.kind === 'gameOver') {
      // Wreck is gone: hold the camera on the spot while the world carries on.
      // Then "press any key", and the view pulls out to the whole system until someone does (autopilot too).
      const over = this.state;
      over.t += this.realDt;
      // The target strip and callouts belong to the world left behind (hidden as they are when paused).
      if (over.t > Game.OVER_HOLD) document.getElementById('hud')!.classList.add('paused');
      this.invuln = 1;
      const waited = (performance.now() - over.at) / 1000;
      if (waited > Game.CONTINUE_AFTER && !over.prompted) {
        over.prompted = true;
        this.shouts.show(document.body.classList.contains('touch') ? 'Tap to continue' : 'Press any key', WHITE_TEXT, 0.8, Game.HOLD);
      }
      // Never quite runs out: it's a key that ends it.
      if (over.left <= 0) over.left = 1e-3;
    } else if (this.phase === 'flip') this.updateFlip(dt);
    else if (this.mode === 'surface') this.updateSurface(dt);
    else this.updateTransit(dt);
    this.updateFight(dt);
    this.satellites.update(dt);
    const ring = this.current.ring;
    if (this.masterWave && ring && this.mode === 'surface' && ring.master.alive) {
      this.masterWave = false;
      this.field.spawnNear(ring.master.u, Game.MASTER_WAVE[0], 30, 60);
    }
    this.routes.update(dt);
    this.shipMesh.visible = !this.over;

    this.updateBullets(dt);
    const body = this.mode === 'surface' ? this.current : null;
    const inside = (p: THREE.Vector3) => !!body && !!this.structs.inside(body, p);
    this.bombSys.update(dt, body, inside, (at) => this.explode(at));
    if (this.flying) {
      this.field.update(dt, this.canBeHurt);
      this.structs.update(dt, this.current, this.field, this.playerView);
    }
    for (const k of this.pickups.update(dt, this.mode === 'surface' ? this.playerView : null)) this.collect(k.kind, k.amount, k.spilt);
    this.radar.update(dt, this.mode === 'surface' ? { u: this.u, f: this.f, alt: this.alt } : null, this.field.enemies, this.pickups.list,
      this.lattice && this.current === this.fight?.core && this.lattice.stage < 3 ? this.lattice.u : null);
    this.particles.update(dt);
    this.blasts.eye.copy(this.camera.position);
    this.blasts.update(dt);
    this.updateShipVisual(dt);
    this.updateCamera(dt);
    // (No engine drone or gun sound: tried both, better without. Audio.engine and Audio.shot are still there.)
    this.updateMusic(dt);
    this.updateHud(dt);
  }

  // ---------------------------------------------------------------- surface

  private updateSurface(dt: number) {
    const b = this.current;
    const inp = this.ctl;
    const S = CFG.ship;

    turn(this.u, this.f, -inp.steer * S.turnRate * dt * b.sign);
    this.speed += (S.speed - this.speed) * damp(S.speedLerp, dt);
    moveAlong(this.u, this.f, this.speed * dt, b.orbit(this.alt));

    // Launch windows: the cap of the body facing each linked body. Open once its key is destroyed.
    const win = this.launchState();

    // Altitude: thrust vs. gravity, clamped to the band.
    const climb = inp.climb;
    this.vAlt += (climb * S.climbAccel - b.gravity * S.gravPull) * dt;
    this.vAlt *= Math.exp(-S.altDamping * dt);
    this.vAlt = THREE.MathUtils.clamp(this.vAlt, -S.maxClimbSpeed, S.maxClimbSpeed);
    this.alt += this.vAlt * dt;
    if (this.alt < b.altMin) { this.alt = b.altMin; this.vAlt = Math.max(0, this.vAlt); }
    if (this.alt > b.altMax) { this.alt = b.altMax; this.vAlt = Math.min(0, this.vAlt); }

    b.upAt(this.u, this.up);
    this.fwd.copy(this.f);
    b.worldPos(this.u, this.alt, this.pos);

    // Warp gates: fly into one to launch. `charge` here is just how close you are (it drives the
    // anticipation effects: tightening rings, bloom, FOV).
    const gate = this.nearestGate();
    let launchTo: Body | null = null;
    if (gate) this.pullAt.copy(gate.center);
    if (gate) {
      const T = CFG.transfer;
      const horiz = this.u.angleTo(gate.axis) * (b.radius + gate.alt);
      const high = THREE.MathUtils.smoothstep(this.alt, gate.alt - 10, gate.alt - gate.r * 0.5);
      this.charge = THREE.MathUtils.clamp(1 - horiz / 45, 0, 1) * high;
      if (horiz < gate.r + T.gateReach && Math.abs(this.alt - gate.alt) < gate.r) launchTo = gate.link.to;
      if (this.charge > 0.3) {
        tmp2.copy(this.fwd).multiplyScalar(-20 - Math.random() * 20);
        this.particles.emit(this.pos, tmp2, COL.ring, 0.3, 4);
      }
    } else this.charge = Math.max(0, this.charge - dt * 2);
    const inWindow = win.state === 'ready';
    if (inWindow) {
      const c = win.link!.to.color;
      this.tfx.window(dt, b, c, this.pos, this.fwd, this.up, this.charge);
      if (this.lastWin !== 'ready') {
        // Crossing into the window: a ripple spreads across the ground under you.
        const g = b.worldPos(this.u, 0.2, new THREE.Vector3());
        this.blasts.ring(g, this.u, c, 26, 0.9);
        this.blasts.ring(g, this.u, 0xffffff, 16, 0.6, 0.08);
        this.audio.windowIn();
      }
    } else this.tfx.hideCharge();
    this.lastWin = win.state;
    if (this.charge > 0) this.bloomBoost = Math.max(this.bloomBoost, this.charge * 0.3);
    if (launchTo) {
      this.startTransit(launchTo);
      return;
    }
    this.updateBeacons();
    if (this.finalGate && !this.ended) {
      const g = this.finalGate;
      const horiz = b.arc(this.u, g.axis);
      if (!gate) b.worldPos(g.axis, g.alt, this.pullAt);
      this.charge = Math.max(this.charge, THREE.MathUtils.clamp(1 - horiz / 45, 0, 1) * THREE.MathUtils.smoothstep(this.alt, g.alt - 6, g.alt - g.r * 0.5));
      if (horiz < g.r + CFG.transfer.gateReach && Math.abs(this.alt - g.alt) < g.r) {
        this.startSlide();
        return;
      }
      // Turn to face you across the surface, like the warp gates, and spin.
      const up = b.upAt(g.axis, tmp2);
      const n = tmp.copy(this.pos).sub(b.worldPos(g.axis, g.alt, tmp3));
      n.addScaledVector(up, -n.dot(up));
      if (n.lengthSq() < 1e-6) n.copy(this.f);
      n.normalize();
      g.hoop.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(tmp3.crossVectors(up, n).normalize(), up, n));
      g.hoop.rotateZ(performance.now() * 0.0012);
      g.glow.material.opacity = 0.3 + 0.15 * Math.sin(performance.now() * 0.004);
    }
    // Holes through the shell: skim the floor over an open one and you drop through.
    const hole = this.nearestHole(b);
    this.updateHoles(dt, hole);
    if (hole && this.alt < b.altMin + 2.2 && b.arc(this.u, hole.u) < HOLE_R + 1) {
      this.startDive(hole);
      return;
    }

    // Flying into structures hurts (pylons are walls you go round or over).
    if (this.canBeHurt && this.structs.inside(b, this.pos, 0.7)) this.hurt();

    // Bombs: drop with K, impact predicted on the ground.
    this.bombCd -= dt;
    const bombVel = Bombs.launchVelocity(this.f, this.up, this.speed, tmp2);
    if (this.bombCd <= 0 && this.bombs > 0 && inp.bomb) {
      this.bombCd = CFG.bomb.cooldown;
      this.bombs -= 1;
      // Out, with something still to crack: say so once the last one's landed (it may have done the job).
      if (this.bombs === 0) this.beats.push({ t: 1.6, fn: () => { if (this.bombs === 0 && this.needsBombs()) { this.shout('NO BOMBS'); this.radio.say('No bombs.'); } } });
      this.bombSys.drop(this.pos, bombVel);
      // The whistle lasts the fall: thrown up at throwUp, pulled down by this world's gravity from this height.
      const g = b.gravity * CFG.bomb.gravity;
      const v0 = CFG.bomb.throwUp;
      this.audio.bombDrop((v0 + Math.sqrt(v0 * v0 + 2 * g * Math.max(0.5, this.alt))) / g);
    }
    this.bombSys.showMarker(this.bombs > 0);
    if (this.bombs > 0) this.bombSys.predict(b, this.pos, bombVel, (p) => !!this.structs.inside(b, p));

    if (inp.fire) this.fireSurface(b);

    this.updateGates(dt);
    const glow = 0.6 + 0.4 * Math.sin(performance.now() * 0.005);
    for (const g of this.routeGlows) {
      g.mats.forEach((m, i) => (m.opacity = g.base[i] * glow));
      g.flare.scale.setScalar(12 + glow * 6);
    }
    this.checkBombSupply(dt);
    this.updatePointers();
  }

  /**
   * Which launch window we're in (if any). Ready when its route is open and we're heading
   * roughly toward the target, so the rail leaves along our heading.
   */
  /**
   * Which launch window you're in, if any. Any heading will do: the warp rail leaves along your
   * heading and only ever curves up toward the target (its control points all sit above the
   * tangent plane), so it can't dip into the planet whichever way you're flying.
   */
  private launchState(): { state: 'none' | 'locked' | 'ready'; link: Link | null } {
    const cosWin = Math.cos(THREE.MathUtils.degToRad(CFG.transfer.windowAngleDeg));
    let best: Link | null = null;
    let bestDot = cosWin;
    for (const l of this.current.links) {
      const d = this.u.dot(windowAxis(this.current, l.to, tmp));
      if (d > bestDot) { bestDot = d; best = l; }
    }
    if (!best) return { state: 'none', link: null };
    return { state: best.open ? 'ready' : 'locked', link: best };
  }

  /** Pointers to this planet's live keys, laid out by bearing across the top third. */
  /**
   * Anti-softlock: you can never be trapped on a planet. If no route out is open and you can't
   * afford to crack the cheapest remaining key (bombs on hand < its hp), with no depot left to shoot
   * and nothing in the air, a supply drops ahead of you with exactly the shortfall. Otherwise bombs
   * have to be earned from depots.
   */
  private checkBombSupply(dt: number) {
    const b = this.current;
    let need = Infinity;
    for (const l of b.links) if (!l.open && l.key?.alive) need = Math.min(need, l.key.hp);
    let short = !b.links.some((l) => l.open) && need !== Infinity && this.bombs < need;
    // Crown's bared master key needs bombs too, whatever routes are open: enough to finish it once you're out.
    const m = b.ring?.master;
    const left = b.ring?.armed && m?.alive ? m.hp : 0;
    if (left && this.bombs === 0) { need = Math.min(3, left); short = true; }
    const trapped = short
      && !b.structures.some((s) => s.kind === 'depot' && s.alive)
      && !this.pickups.list.some((p) => p.kind === 'bomb')
      && !this.bombSys.active;
    this.stranded = trapped ? this.stranded + dt : 0;
    if (this.stranded < CFG.bomb.supplyDelay) return;
    this.stranded = 0;
    this.supplyAmount = need - this.bombs;
    const u = this.u.clone(), f = this.f.clone();
    moveAlong(u, f, CFG.bomb.supplyDist, b.orbit(0));
    const at = b.worldPos(u, (b.altMin + b.altMax) / 2, new THREE.Vector3());
    this.pickups.spawn(b, at, 'bomb', true);
    this.blasts.ring(b.worldPos(u, 0.2, new THREE.Vector3()), u, 0xffe066, 14, 0.8);
    this.particles.burst(at, COL.bomb, 60, 12);
    this.shout('SUPPLY');
  }
  private supplyAmount = 0;

  /**
   * Horizon pointers to goal-level targets on this world: keys, open gates, holes, Crown's master
   * key and final gate, Kettle's anchors and the Lattice, a hollow's powerup carriers, bombs and the way out, a bomb supply.
   * No enemies, depots or repairs.
   */
  private updatePointers() {
    const b = this.current;
    const right = tmp3.crossVectors(this.f, this.up).normalize();
    type M = { u: THREE.Vector3; color: THREE.Color | string; label: string; minor?: boolean };
    const marks: M[] = [];
    const hex = (c: THREE.Color | string) => (typeof c === 'string' ? c : `#${c.getHexString()}`);
    const dist = (u: THREE.Vector3) => this.u.angleTo(u);

    const F = this.fight;
    const ring = b.ring;
    const sup = this.pickups.list.find((p) => p.kind === 'bomb');
    const keys = b.links.filter((l) => !l.open && l.key?.alive).map((l) => l.key!);
    const carriers = this.field.enemies.filter((e) => e.shown);
    const gates = b.links.filter((l) => l.open).map((l) => ({ l, u: windowAxis(b, l.to, new THREE.Vector3()) }));

    if (F && (b === F.chamber || b === F.core)) {
      if (b === F.chamber) for (const s of F.anchors) if (s.alive) marks.push({ u: s.u, color: s.base, label: s.kind });
      if (b === F.core && this.lattice && this.lattice.stage < 3) marks.push({ u: this.lattice.u, color: '#f0e6ff', label: 'lattice' });
    } else if (b.inverted) {
      for (const w of carriers) marks.push({ u: w.u, color: new THREE.Color(PICKUP_INFO[w.shown!].color), label: w.shown! });
      for (const p of this.pickups.list) if (p.kind === 'bomb' && p.body === b) marks.push({ u: p.u, color: '#ffe066', label: 'bombs', minor: true });
      const exit = b.holes.find((h) => h.open);
      if (exit) marks.push({ u: exit.u, color: exit.to.color, label: `↑ ${exit.to.name}` });
    } else {
      for (const k of keys) marks.push({ u: k.u, color: k.link!.to.color, label: `key → ${k.link!.to.name}` });
      for (const g of gates) marks.push({ u: g.u, color: g.l.to.color, label: `→ ${g.l.to.name}` });
      for (const h of b.holes) {
        if (h.hatch?.alive) marks.push({ u: h.u, color: h.to.color, label: `hatch → ${h.to.name}` });
        else if (h.open) marks.push({ u: h.u, color: h.to.color, label: `↓ ${h.to.name}` });
      }
      // Always marked: sealed, in the key's own warm white, dimmed (grey vanished against Crown's red).
      if (ring && !ring.cleared && ring.master.alive) marks.push({ u: ring.master.u, color: ring.armed ? WHITE_C : '#c8bc98', label: ring.armed ? 'master key' : 'master key · sealed' });
      if (this.finalGate) marks.push({ u: this.finalGate.axis, color: WHITE_C, label: 'final gate' });
    }
    if (sup && !b.inverted) marks.push({ u: sup.u, color: '#ffe066', label: 'bombs' });
    const list: Marker[] = marks.map((m) => {
      const dir = tangentToward(this.u, m.u, tmp);
      const bearing = Math.atan2(dir.dot(right), dir.dot(this.f));
      return {
        x: 0.5 + THREE.MathUtils.clamp(bearing / (Math.PI / 2), -1, 1) * 0.42,
        rot: bearing,
        color: hex(m.color),
        label: `${m.label} ${Math.round(dist(m.u) * b.radius)}`.trim(),
        ahead: Math.abs(bearing) < 0.12,
        minor: m.minor,
      };
    });
    // Side targets under the rest.
    list.sort((p, q) => Number(!!q.minor) - Number(!!p.minor));
    this.hud.pointers(list);
  }

  /** Visualise each launch window as a circle on the surface in its destination's colour; open ones get a beam. */
  private buildBeacon() {
    this.beacon.clear();
    this.routeGlows = [];
    const before = this.gates;
    this.gates = [];
    for (const link of this.current.links) this.buildWindow(link);
    // Rebuilt because another one's opened: those already here stay as open as they were.
    for (const g of this.gates) g.wake = before.find((o) => o.link === g.link)?.wake ?? g.wake;
    for (const h of this.current.holes) if (h.open) this.buildHole(this.current, h);
    this.finalGate = null;
    if (this.current.ring?.cleared) this.buildFinalGate(this.current.ring);
    this.beacon.position.copy(this.current.center);
    this.beacon.visible = this.mode === 'surface';
  }

  /**
   * Untravelled open route: a soft column of light up the beam, a glowing halo ring and a
   * flare at the top. Pulsed in updateSurface via routeGlows.
   */
  private buildRouteGlow(link: Link, axis: THREE.Vector3, ringGeo: THREE.BufferGeometry) {
    const b = this.current;
    const add = <T extends THREE.Material>(m: T) => {
      m.transparent = true;
      m.blending = THREE.AdditiveBlending;
      m.depthWrite = false;
      return m;
    };
    const h = b.altMax * 3;
    const colMat = add(new THREE.MeshBasicMaterial({ color: link.to.color, side: THREE.DoubleSide, opacity: 0.25 }));
    const column = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 2.2, h, 16, 1, true).translate(0, h / 2, 0), colMat);
    column.position.copy(axis).multiplyScalar(b.radius);
    column.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    const haloMat = add(new THREE.LineBasicMaterial({ color: link.to.color, opacity: 0.6 }));
    const halo = new THREE.LineLoop(ringGeo, haloMat);
    halo.scale.setScalar(1.004);
    const flareMat = add(new THREE.SpriteMaterial({ map: this.glowTex, color: link.to.color, opacity: 0.8 }));
    const flare = new THREE.Sprite(flareMat);
    flare.position.copy(axis).multiplyScalar(b.radius + h);
    flare.scale.setScalar(14);
    this.beacon.add(column, halo, flare);
    this.routeGlows.push({ mats: [colMat, haloMat, flareMat], base: [0.25, 0.6, 0.8], flare });
  }

  /** A hoop floating at the top of the band over the window centre: heavy worlds hold it low, light ones high. */
  private buildGate(link: Link, axis: THREE.Vector3) {
    const b = this.current;
    const T = CFG.transfer;
    const R = THREE.MathUtils.clamp((b.altMax - b.altMin) * 0.3, T.gateMin, T.gateMax);
    const alt = b.altMax - R * 0.5;
    const add = <M extends THREE.Material>(m: M) => {
      m.transparent = true;
      m.blending = THREE.AdditiveBlending;
      m.depthWrite = false;
      return m;
    };
    const hoop = new THREE.Group();
    const circle = (r: number, n = 64) => new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: n }, (_, i) => new THREE.Vector3(Math.cos((i / n) * Math.PI * 2) * r, Math.sin((i / n) * Math.PI * 2) * r, 0)),
    );
    const c = link.to.color;
    hoop.add(new THREE.LineLoop(circle(R), add(new THREE.LineBasicMaterial({ color: c }))));
    hoop.add(new THREE.LineLoop(circle(R * 0.82), add(new THREE.LineBasicMaterial({ color: 0xffffff, opacity: 0.5 }))));
    hoop.add(new THREE.Mesh(new THREE.CircleGeometry(R, 48), add(new THREE.MeshBasicMaterial({ color: c.clone().multiplyScalar(0.08), side: THREE.DoubleSide }))));
    // four spokes pointing in, so it reads as a target from any distance
    const spokes: THREE.Vector3[] = [];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      spokes.push(new THREE.Vector3(Math.cos(a), Math.sin(a), 0).multiplyScalar(R * 1.35), new THREE.Vector3(Math.cos(a), Math.sin(a), 0).multiplyScalar(R * 1.02));
    }
    hoop.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(spokes), add(new THREE.LineBasicMaterial({ color: c }))));
    const center = b.worldPos(axis, alt, new THREE.Vector3());
    hoop.position.copy(center).sub(b.center);
    const glow = new THREE.Sprite(add(new THREE.SpriteMaterial({ map: this.glowTex, color: c, opacity: 0.7 })));
    glow.position.copy(hoop.position);
    glow.scale.setScalar(R * 2);
    this.beacon.add(hoop, glow);
    this.gates.push({ link, axis: axis.clone(), center, alt, r: R, wake: T.gateWake, hoop, glow });
  }

  /**
   * An open hole: a dark well in the floor with a swirl turning in it, in the colour of where it leads,
   * and a thin beam so you can find it again.
   */
  private buildHole(b: Body, hole: Hole) {
    if (b !== this.current) return;
    const c = hole.to.color;
    const add = <M extends THREE.Material>(m: M) => {
      m.transparent = true;
      m.blending = THREE.AdditiveBlending;
      m.depthWrite = false;
      return m;
    };
    const g = new THREE.Group();
    g.position.copy(hole.u).multiplyScalar(b.orbit(0.12));
    orient(g, b.upAt(hole.u, new THREE.Vector3()), tangentToward(hole.u, new THREE.Vector3(0, 1, 0), new THREE.Vector3()));
    const well = new THREE.Mesh(new THREE.CircleGeometry(HOLE_R, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: c.clone().multiplyScalar(0.04), side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    g.add(well);
    const loop = (r: number, n = 48) => new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: n }, (_, i) => new THREE.Vector3(Math.cos((i / n) * Math.PI * 2) * r, 0.05, Math.sin((i / n) * Math.PI * 2) * r)),
    );
    g.add(new THREE.LineLoop(loop(HOLE_R), add(new THREE.LineBasicMaterial({ color: c }))));
    g.add(new THREE.LineLoop(loop(HOLE_R * 1.25), add(new THREE.LineBasicMaterial({ color: c, opacity: 0.35 }))));
    const swirl = new THREE.Group();
    const arms: THREE.Vector3[] = [];
    for (let a = 0; a < 6; a++) {
      for (let i = 0; i < 12; i++) {
        const k0 = i / 12, k1 = (i + 1) / 12;
        const at = (k: number) => {
          const t = (a / 6) * Math.PI * 2 + k * 2.4;
          const r = HOLE_R * (1 - k) * 0.95;
          return new THREE.Vector3(Math.cos(t) * r, 0.08, Math.sin(t) * r);
        };
        arms.push(at(k0), at(k1));
      }
    }
    swirl.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(arms), add(new THREE.LineBasicMaterial({ color: c, opacity: 0.8 }))));
    g.add(swirl);
    const beam = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, b.altMax * 2.5, 0)]),
      add(new THREE.LineBasicMaterial({ color: c, opacity: 0.4 })));
    g.add(beam);
    // Funnel: rings stepping down into the hole, drawn through the ground so you can see it goes somewhere.
    const funnel = new THREE.Group();
    const funnelMats: THREE.LineBasicMaterial[] = [];
    for (let k = 1; k <= 6; k++) {
      const m = add(new THREE.LineBasicMaterial({ color: c, opacity: 0.5 }));
      m.depthTest = false;
      funnelMats.push(m);
      const ring = new THREE.LineLoop(loop(HOLE_R * (1 - k * 0.12)), m);
      ring.position.y = -k * 1.7;
      ring.renderOrder = 2;
      funnel.add(ring);
    }
    g.add(funnel);
    // Chevrons on the ground, drawing in toward the hole.
    const chevrons: { obj: THREE.Object3D; mat: THREE.LineBasicMaterial; phase: number }[] = [];
    for (let i = 0; i < 8; i++) {
      const pivot = new THREE.Group();
      pivot.rotation.y = (i / 8) * Math.PI * 2;
      const mat = add(new THREE.LineBasicMaterial({ color: c, opacity: 0 }));
      const v = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0.6, 0.06, -0.9), new THREE.Vector3(-0.3, 0.06, 0), new THREE.Vector3(-0.3, 0.06, 0), new THREE.Vector3(0.6, 0.06, 0.9),
      ]), mat);
      pivot.add(v);
      g.add(pivot);
      chevrons.push({ obj: v, mat, phase: (i % 2) * 0.5 });
    }
    g.userData = { swirl, funnel, funnelMats, chevrons, spin: 0, flow: 0 };
    this.beacon.add(g);
    hole.mesh = g;
  }

  /**
   * Open holes turn and draw in, and wind up as you come in low over one: the funnel tightens and
   * brightens, the chevrons race, and sparks get sucked down, so you know you're about to drop.
   */
  private updateHoles(dt: number, near: Hole | null) {
    const b = this.current;
    for (const h of b.holes) {
      const m = h.mesh;
      if (!m) continue;
      const d = b.arc(this.u, h.u);
      const low = 1 - THREE.MathUtils.smoothstep(this.alt, b.altMin + 2.2, b.altMin + 9);
      const k = h === near ? THREE.MathUtils.clamp(1 - d / 30, 0, 1) * low : 0;
      const vis = 1 - THREE.MathUtils.smoothstep(d, 50, 110);
      const ud = m.userData as { swirl: THREE.Object3D; funnel: THREE.Object3D; funnelMats: THREE.LineBasicMaterial[];
        chevrons: { obj: THREE.Object3D; mat: THREE.LineBasicMaterial; phase: number }[]; spin: number; flow: number };
      ud.spin += dt * (1.6 + 7 * k);
      ud.flow += dt * (0.5 + 1.5 * k);
      ud.swirl.rotation.y = -ud.spin;
      ud.funnel.rotation.y = ud.spin * 0.5;
      ud.funnel.scale.setScalar(1 - 0.25 * k);
      ud.funnelMats.forEach((mat, i) => (mat.opacity = vis * (0.25 + 0.6 * k) * (1 - i * 0.12) * (0.75 + 0.25 * Math.sin(ud.spin * 3 - i))));
      for (const c of ud.chevrons) {
        const p = (ud.flow + c.phase) % 1; // 0 outside → 1 at the rim
        c.obj.position.x = THREE.MathUtils.lerp(11, HOLE_R + 0.6, p);
        c.mat.opacity = vis * Math.sin(p * Math.PI) * (0.35 + 0.65 * k);
      }
      if (k > 0.15) {
        this.bloomBoost = Math.max(this.bloomBoost, 0.35 * k);
        if (Math.random() < k) {
          // A spark from round the rim, pulled down into the hole.
          const up = b.upAt(h.u, tmp);
          const side = randomUnit(tmp2).addScaledVector(up, -tmp2.dot(up)).normalize();
          const at = b.worldPos(h.u, 0.4, tmp3).addScaledVector(side, HOLE_R * 2.2);
          const vel = side.multiplyScalar(-HOLE_R * 3).addScaledVector(up, -6);
          this.particles.emit(at, vel, h.to.color, 0.5, 0.5);
        }
      }
    }
  }

  /** The nearest open hole through this body's shell, if one's close. */
  private nearestHole(b: Body) {
    let best: Hole | null = null;
    let bestDot = Math.cos(40 / b.radius);
    for (const h of b.holes) {
      if (!h.open) continue;
      const d = this.u.dot(h.u);
      if (d > bestDot) { bestDot = d; best = h; }
    }
    return best;
  }

  /**
   * Crown's beacons light as their routes open, wherever you are. Seen happen (on Crown), it flares.
   * With every one lit, the master key's dome comes down and Crown goes on alert.
   */
  private updateBeacons() {
    const crown = this.bodies.find((o) => o.ring);
    const ring = crown?.ring;
    if (!crown || !ring) return;
    const here = crown === this.current;
    for (const s of ring.beacons) {
      if (s.live || !s.link!.open) continue;
      s.live = true;
      if (!here) continue;
      const c = s.link!.to.color;
      const g = crown.worldPos(s.u, 0.2, new THREE.Vector3());
      const up = crown.upAt(s.u, new THREE.Vector3());
      this.blasts.ring(g, up, c, 12, 0.6);
      this.blasts.pillar(g, up, c, 50, 1, 0.6);
      this.particles.burst(crown.worldPos(s.u, 6, new THREE.Vector3()), c, 50, 10, 0.6);
      this.addRumble(0.3);
      this.audio.swell(220 * Math.pow(2, ring.beacons.indexOf(s) / 12));
    }
    if (ring.armed || !ring.beacons.every((x) => x.live)) return;
    ring.armed = true;
    crown.roster.count += 6;
    this.headline('Crown armed', crown.color, 1.5, 2.8);
    this.radio.say('Crown armed. Bomb the master key.');
    const m = ring.master;
    // The dome stays, held up now by a ring of guards, and the key calls in its defence.
    this.raiseMasterGuard(crown, m, Game.MASTER_GUARDS[0]);
    if (!here) return;
    const g = crown.worldPos(m.u, 0.2, new THREE.Vector3());
    const up = crown.upAt(m.u, new THREE.Vector3());
    (ring.line.material as THREE.LineBasicMaterial).opacity = 0.9;
    this.blasts.shell(crown.worldPos(m.u, 8, new THREE.Vector3()), m.base, 16, 0.8);
    this.blasts.ring(g, up, 0xffffff, 60, 1);
    this.blasts.pillar(g, up, 0xffffff, 120, 2, 1);
    this.particles.burst(crown.worldPos(m.u, 8, new THREE.Vector3()), m.base, 160, 20, 1);
    this.hud.flash('#ff4a6a', 0.25, 0.8);
    this.audio.shatter();
    this.audio.swell(110, 2.5);
    this.addRumble(1);
    this.addShake(0.6);
    this.bloomBoost = Math.max(this.bloomBoost, 0.5);
  }

  /** A wave of the master key's defenders is owed for when you land on Crown. */
  private masterWave = false;
  /** Guards round the master key for each of its bombs to go: fewer as it weakens. */
  private static readonly MASTER_GUARDS = [6, 5, 4];
  /** Each time its guards rise, a wave of Crown's defenders comes in round the key. */
  private static readonly MASTER_WAVE = [4, 5, 6];

  /** Raise the master key's guard ring (and its dome), with a wave of defenders if you're there to meet them. */
  private raiseMasterGuard(crown: Body, m: Structure, count: number) {
    const guards = guardMaster(crown, m, count);
    this.shownKey = ''; // the new turrets follow the world's show/hide
    this.showStructures();
    // Armed from another world: the first wave waits for you to land.
    if (crown !== this.current || this.mode !== 'surface') { this.masterWave = true; return; }
    this.masterWave = false;
    const step = Math.max(0, SPECS.master.hp - m.hp);
    this.field.spawnNear(m.u, Game.MASTER_WAVE[Math.min(step, Game.MASTER_WAVE.length - 1)], 30, 60);
    for (const g of guards) {
      const at = crown.worldPos(g.u, 0.2, new THREE.Vector3());
      const up = crown.upAt(g.u, new THREE.Vector3());
      this.blasts.pillar(at, up, COL.hurt, 18, 0.6, 0.4);
      this.particles.burst(crown.worldPos(g.u, 2, new THREE.Vector3()), COL.hurt, 30, 8, 0.5);
    }
  }

  /** A bomb landed on the bared master key and it held: after a beat, the dome and a smaller guard ring come back. */
  private onMasterHit(m: Structure) {
    const crown = this.current;
    if (!crown.ring) return;
    const step = SPECS.master.hp - m.hp;
    this.shout(`MASTER KEY ${step}/${SPECS.master.hp}`);
    this.addRumble(0.6);
    this.beats.push({ t: 1.6, fn: () => {
      if (!m.alive || m.shield || crown !== this.current) return;
      const now = SPECS.master.hp - m.hp;
      this.raiseMasterGuard(crown, m, Game.MASTER_GUARDS[Math.min(now, Game.MASTER_GUARDS.length - 1)]);
      this.shout('SHIELD BACK UP');
      this.radio.say('Master key shielded.');
      this.audio.swell(110, 1.2);
    } });
  }

  /** The master key's gone: the ring burns out and the final gate rises on the pole. */
  private clearRing(ring: SocketRing) {
    ring.cleared = true;
    this.headline('Final gate');
    this.radio.say('Final gate.');
    const b = this.current;
    const g = b.worldPos(ring.axis, 0.2, new THREE.Vector3());
    const up = b.upAt(ring.axis, new THREE.Vector3());
    (ring.line.material as THREE.LineBasicMaterial).opacity = 0;
    this.slowmo = 0.9;
    this.addRumble(1.4);
    this.beats.push({ t: 0.5, fn: () => {
      this.blasts.flash(g, 0xffffff, 30, 0.6);
      this.blasts.pillar(g, up, 0xffffff, 260, 3, 1.6);
      this.blasts.pillar(g, up, b.color, 260, 6, 2.2);
      for (let i = 0; i < 3; i++) this.blasts.ring(g, up, i === 1 ? 0xffffff : b.color, 40 + i * 30, 1.2 + i * 0.3, i * 0.15);
      this.particles.burst(g, new THREE.Color(0xffffff), 200, 30, 1.4);
      this.addShake(1);
      this.bloomBoost = 0.7;
      this.buildBeacon();
    } });
  }

  private buildFinalGate(ring: SocketRing) {
    const b = this.current;
    const R = 3.4;
    const alt = b.altMax - R * 0.5;
    const add = <M extends THREE.Material>(m: M) => {
      m.transparent = true;
      m.blending = THREE.AdditiveBlending;
      m.depthWrite = false;
      return m;
    };
    const circle = (r: number, n = 64) => new THREE.BufferGeometry().setFromPoints(
      Array.from({ length: n }, (_, i) => new THREE.Vector3(Math.cos((i / n) * Math.PI * 2) * r, Math.sin((i / n) * Math.PI * 2) * r, 0)),
    );
    const hoop = new THREE.Group();
    hoop.add(new THREE.LineLoop(circle(R), add(new THREE.LineBasicMaterial({ color: 0xffffff }))));
    hoop.add(new THREE.LineLoop(circle(R * 1.25), add(new THREE.LineBasicMaterial({ color: b.color }))));
    hoop.add(new THREE.LineLoop(circle(R * 0.8), add(new THREE.LineBasicMaterial({ color: 0xffe066, opacity: 0.7 }))));
    const ticks: THREE.Vector3[] = [];
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      ticks.push(new THREE.Vector3(Math.cos(a) * R * 1.3, Math.sin(a) * R * 1.3, 0), new THREE.Vector3(Math.cos(a) * R * 1.6, Math.sin(a) * R * 1.6, 0));
    }
    hoop.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(ticks), add(new THREE.LineBasicMaterial({ color: 0xffffff }))));
    hoop.position.copy(ring.axis).multiplyScalar(b.orbit(alt));
    const glow = new THREE.Sprite(add(new THREE.SpriteMaterial({ map: this.glowTex, color: 0xffffff, opacity: 0.4 })));
    glow.position.copy(hoop.position);
    glow.scale.setScalar(R * 5);
    const beam = new THREE.Line(new THREE.BufferGeometry().setFromPoints([ring.axis.clone().multiplyScalar(b.orbit(0)), ring.axis.clone().multiplyScalar(b.orbit(b.altMax * 8))]),
      add(new THREE.LineBasicMaterial({ color: 0xffffff, opacity: 0.6 })));
    this.beacon.add(hoop, glow, beam);
    this.finalGate = { axis: ring.axis.clone(), alt, r: R, hoop, glow };
  }

  /** Through the final gate: the stage is clear. Time all but stops and the camera lifts away. */
  private win() {
    if (this.ended) return;
    this.state = { kind: 'won', left: 10, len: 10 };
    this.score += 10000;
    this.charge = 0;
    this.tfx.hideCharge();
    this.blasts.flash(this.pos, 0xffffff, 30, 0.8);
    this.blasts.shell(this.pos, 0xffffff, 20, 1);
    this.blasts.shell(this.pos, this.current.color, 34, 1.4, 0.1);
    this.particles.burst(this.pos, new THREE.Color(0xffffff), 260, 30, 1.6);
    this.hud.flash('#ffffff', 0.7, 1.2);
    this.bloomBoost = 0.8;
    this.headline('Stage clear', undefined, 2, 9);
    this.radio.say('Stage clear.');
    this.audio.bigBoom({}, [261.6, 329.6, 392, 493.9]);
  }

  // ---------------------------------------------------------------- the fight inside Kettle

  /**
   * Which track, and how hard it goes: Kettle (and the fight inside it) has its acid; warps and, for now,
   * the other worlds drift. Energy follows how many enemies are close, and the fight.
   */
  private updateMusic(dt: number) {
    // The gate's pull: only on a surface (a warp's own charge readout is something else).
    this.audio.pull(this.mode === 'surface' ? this.charge : 0, this.placeOf(this.pullAt, 1).pan);
    this.audio.follow();
    const m = this.music;
    if (!m) return;
    const b = this.current;
    const tr = this.transit;
    const worlds: Record<string, TrackName> = { Kettle: 'kettle', Halo: 'halo', Mire: 'mire', Hollow: 'hollow', Vane: 'vane', Crown: 'crown', Crucible: 'crucible', Core: 'core' };
    // A drop through a hole goes straight to the inside world's track.
    // Going into a transit or coming out of one, the change is immediate, on the launch or the capture.
    const moved = !!tr !== this.wasTransit;
    this.wasTransit = !!tr;
    const want = tr ? (tr.kind === 'slide' ? 'slide' : tr.kind === 'hole' ? worlds[tr.target.name] ?? 'warp' : 'warp') : worlds[b.name] ?? 'warp';
    if (this.musicReset) m.restart(want);
    else m.play(want, moved);
    this.musicReset = false;
    let near = 0;
    if (this.mode === 'surface') for (const e of this.field.enemies) if (e.pos.distanceTo(this.pos) < 80) near++;
    const fight = this.phase === 'off' ? 0 : this.phase === 'core' || this.phase === 'dying' ? 0.8 : 0.45;
    const target = Math.min(1, near / 5 + fight + (this.structsNear() ? 0.3 : 0));
    this.energy += (target - this.energy) * damp(target > this.energy ? 1.5 : 0.3, dt);
    m.energy = this.energy;
    m.open = this.charge;
    const left = this.mode === 'surface' && !tr ? this.field.waves.left : 0;
    this.motif?.set(left > 0 ? this.field.waves.wing.name : null, left);
    if (left > 0) {
      const p = this.placeOf(this.field.waves.centre(tmp3), 1);
      this.motif?.place((p.pan ?? 0) * 1.1, p.far ?? 0);
    }
  }

  /** Inside a fort: firing structures close by. */
  private structsNear() {
    if (this.mode !== 'surface') return false;
    const b = this.current;
    for (const s of b.structures) {
      if (!s.alive || (s.kind !== 'turret' && s.kind !== 'flak')) continue;
      if (b.arc(this.u, s.u) < 45) return true;
    }
    return false;
  }

  /** Stereo position and distance level of a world point, for a sound. `k` scales the level. */
  private at(p: THREE.Vector3, k = 1, vel?: THREE.Vector3): Pos {
    return { ...this.placeOf(p, k, vel), src: p.clone(), k, vel: vel?.clone() };
  }

  /**
   * Doppler for a world point (moving at `vel`): the playback rate, from how fast you're closing on it or leaving
   * it. Tuned by ear, not physics: nearly everything is ahead of you, so that only sharpens a little and the drop
   * as it goes by does the work. In a tunnel all of it is ahead, so only the drop is left.
   */
  private doppler(p: Vec, vel?: Vec) {
    if (!this.alive) return 1;
    const D = CFG.doppler;
    const v = tmpA.copy(this.fwd).multiplyScalar(this.speed).addScaledVector(this.up, this.transit ? 0 : this.vAlt);
    if (vel) { v.x -= vel.x; v.y -= vel.y; v.z -= vel.z; }
    const x = p.x - this.pos.x, y = p.y - this.pos.y, z = p.z - this.pos.z;
    const k = (v.x * x + v.y * y + v.z * z) / (Math.hypot(x, y, z) + D.near) / D.full;
    const semis = k > 0 ? (this.transit ? 0 : D.up * Math.min(1, k)) : D.down * Math.max(-1, k);
    return Math.pow(2, semis / 12);
  }

  /** Pan, level, air and Doppler for a world point as heard from the camera right now. */
  private placeOf(p: Vec, k: number, vel?: Vec): Pos {
    const rate = this.doppler(p, vel);
    const v = tmpA.set(p.x, p.y, p.z).applyMatrix4(this.camera.matrixWorldInverse);
    const d = v.length();
    // Falls off fast past arm's length, and loses its top end with distance.
    // In a tunnel everything happens well ahead of you, and the walls carry it: it falls off far more slowly.
    const tube = !!this.transit;
    const x = tube ? Math.max(0, d - 30) / 130 : Math.max(0, d - 12) / 28;
    return { pan: THREE.MathUtils.clamp(v.x / (Math.abs(v.z) + 8), -1, 1) * 0.85, gain: k / (1 + x ** 1.6), far: Math.min(1, d / (tube ? 450 : 180)), rate };
  }

  /** A face broken on the way in: a ripple across it, sparks, a kick of FOV. */
  private punch(body: Body, c: THREE.Color, big: boolean) {
    const u = new THREE.Vector3();
    body.locate(this.pos, u);
    const g = body.worldPos(u, 0.1, new THREE.Vector3());
    this.blasts.ring(g, u, c, big ? 55 : 40, 0.9);
    this.blasts.ring(g, u, 0xffffff, big ? 16 : 12, 0.35, 0.04);
    this.particles.burst(g, c, big ? 120 : 70, 22, 0.7);
    this.particles.burst(g, new THREE.Color(0xffffff), 30, 14, 0.35);
    this.hud.flash('#ffffff', big ? 0.18 : 0.12, 0.2);
    this.fovKick = big ? 16 : 10;
    this.addShake(big ? 0.6 : 0.4);
    this.bloomBoost = Math.max(this.bloomBoost, big ? 0.3 : 0.2);
    this.audio.punch(big);
  }

  /** Out of the slide onto the chamber wall: the anchors hold the core, the core holds the line. */
  private startFight() {
    const F = this.fight!;
    this.phase = 'anchors';
    this.strikeCd = 4;
    const hot = F.core.color;
    this.blasts.flash(this.pos, hot, 20, 0.6);
    this.blasts.shell(this.pos, hot, 16, 0.8);
    this.addRumble(0.8);
    this.headline('Crucible', F.chamber.color);
    this.radio.say('Crucible. Break the anchors.');
    // The core answers: a flare at the centre.
    this.blasts.shell(F.chamber.center, hot, 30, 1.4, 0.3);
    this.particles.burst(F.chamber.center, hot, 120, 30, 1.2);
  }

  private updateFight(dt: number) {
    const F = this.fight;
    if (!F || this.phase === 'off') return;
    const t = this.rumbleT;
    const hot = F.core.color;
    const live = F.anchors.filter((a) => a.alive).length;
    // Phase 1: the shield turns and throbs; it charges up (brighter, bigger glow) as a strike comes due.
    const due = this.strikes.list.reduce((m, s) => Math.max(m, s.t / s.T), 0);
    F.shield.rotation.y += dt * 0.5;
    F.shield.rotation.x += dt * 0.2;
    (F.shield as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>).material.opacity = F.shield.visible ? 0.25 + 0.1 * Math.sin(t * 3) + 0.4 * due : 0;
    if (this.phase !== 'flip') F.glow.material.opacity = 0.4 + 0.1 * Math.sin(t * 2) + 0.5 * due;
    if (this.phase === 'anchors' || this.phase === 'flip') {
      F.core.group.rotation.y += dt * 0.2;
      for (const a of F.anchors) {
        if (!a.alive || !a.tether) continue;
        ((a.tether as THREE.Line).material as THREE.LineBasicMaterial).opacity = 0.3 + 0.25 * Math.sin(t * 5 + a.id) + 0.3 * due;
      }
    }
    if (this.phase === 'dying') return;

    // On the core, the Lattice runs the fight (its lance comes down as a strike).
    // In the Crucible, strikes are called down where you're heading, more often as the anchors fall.
    const b = this.current;
    const ok = this.flying && this.alive && (b === F.chamber || b === F.core);
    this.strikeCd -= dt;
    if (this.lattice && this.phase === 'core') this.lattice.update(dt, { u: this.u, f: this.f, alt: this.alt, speed: this.speed, pos: this.pos, live: ok && this.current === F.core });
    if (ok && this.phase === 'anchors' && this.strikeCd <= 0) {
      this.strikeCd = 2.6 + live * 0.5 + Math.random();
      const T = 1.5;
      const ahead = (s: number) => {
        const u = this.u.clone(), f = this.f.clone();
        moveAlong(u, f, s, b.orbit(0));
        return u;
      };
      // From the core at the centre.
      const src = (u: THREE.Vector3) => F.core.center.clone().addScaledVector(u, F.core.radius * F.small);
      const lead = this.speed * T * 0.9;
      // One at first; a line of them down your path once it's down to its last anchors.
      const ks = live <= 2 ? [0.6, 1, 1.4] : [1];
      for (const k of ks) {
        const u = ahead(lead * k);
        this.strikes.add(b, u, src(u), T + (k - 1) * 0.4, 5.5, hot);
      }
      this.audio.strikeCharge(T, this.at(b.worldPos(ahead(lead), 0, new THREE.Vector3())));
    }
    this.strikes.update(dt, (s) => this.strikeLands(s));
  }

  private strikeLands(s: Strike) {
    const b = s.body;
    const g = b.worldPos(s.u, 0.2, new THREE.Vector3());
    const up = b.upAt(s.u, new THREE.Vector3());
    const c = this.fight!.core.color;
    const len = s.src.distanceTo(g);
    this.blasts.pillar(g, up, c, len, s.r * 0.9, 0.6);
    this.blasts.pillar(g, up, 0xffffff, len, s.r * 0.3, 0.35);
    this.blasts.ring(g, up, c, s.r * 3, 0.6);
    this.blasts.ring(g, up, 0xffffff, s.r * 1.4, 0.3);
    this.blasts.flash(g, c, s.r * 3, 0.3);
    this.particles.burst(g, c, 60, 18, 0.7);
    const near = this.pos.distanceTo(g);
    this.addShake(Math.max(0, 0.6 - near / 120));
    this.audio.strikeLand(this.at(g, 1.3));
    if (b !== this.current || this.mode !== 'surface') return;
    // A column: height doesn't save you, only getting out from under it.
    if (b.arc(this.u, s.u) < s.r && this.canBeHurt) this.hurt();
  }

  private anchorDown(s: Structure) {
    const F = this.fight!;
    const b = F.chamber;
    if (s.tether) b.group.remove(s.tether);
    const g = b.worldPos(s.u, 0.2, new THREE.Vector3());
    const up = b.upAt(s.u, new THREE.Vector3());
    const c = F.core.color;
    // The tether snaps: a flash running up it to the core, which flinches.
    this.blasts.pillar(g, up, c, b.radius, 3, 1.2);
    this.blasts.pillar(g, up, 0xffffff, b.radius, 1, 0.7);
    for (let i = 0; i < 2; i++) this.blasts.ring(g, up, i ? c : 0xffffff, 14 + i * 12, 0.9 + i * 0.3, i * 0.12);
    this.blasts.shell(F.chamber.center, c, 22, 0.8, 0.25);
    this.particles.burst(g, c, 200, 28, 1.2);
    this.addRumble(0.8);
    this.slowmo = Math.max(this.slowmo, 0.4);
    this.bloomBoost = Math.max(this.bloomBoost, 0.4);
    const left = F.anchors.filter((a) => a.alive).length;
    if (left > 0) {
      this.shout(`ANCHOR ${F.anchors.length - left}/${F.anchors.length}`);
      return;
    }
    // Last one: the shield goes, and the core starts to swell.
    this.strikes.clear();
    this.slowmo = 0.9;
    this.beats.push({ t: 0.6, fn: () => {
      F.shield.visible = false;
      const o = F.chamber.center;
      this.blasts.flash(o, 0xffffff, 50, 0.8);
      this.blasts.shell(o, c, 40, 1.4);
      this.blasts.shell(o, 0xffffff, 24, 0.8);
      this.particles.burst(o, c, 300, 40, 1.6);
      this.hud.flash('#ffffff', 0.35, 0.8);
      this.addRumble(1.4);
      this.addShake(0.8);
      this.bloomBoost = 0.7;
      this.startFlip();
    } });
  }

  /** The core swells to fill the chamber, and you turn over onto it: the floor becomes the sky. */
  private startFlip() {
    this.phase = 'flip';
    this.strikes.clear();
    this.flipT = 0;
    this.flipFrom = this.current.orbit(this.alt);
    this.clearField();
    this.hud.pointers([]);
    this.invuln = Math.max(this.invuln, 99);
    this.audio.riser(Game.FLIP);
  }

  private static readonly FLIP = 4.5;

  private updateFlip(dt: number) {
    const F = this.fight!;
    const core = F.core;
    this.flipT += dt;
    const k = Math.min(1, this.flipT / Game.FLIP);
    const e = k * k * (3 - 2 * k);
    const altEnd = (core.altMin + core.altMax) * 0.5;
    core.group.scale.setScalar(THREE.MathUtils.lerp(F.small, 1, e));
    F.glow.scale.setScalar(THREE.MathUtils.lerp(60, 260, e));
    F.glow.material.opacity = 0.5 * (1 - e);
    const d = THREE.MathUtils.lerp(this.flipFrom, core.orbit(altEnd), e);
    this.speed += (CFG.ship.speed - this.speed) * damp(3, dt);
    moveAlong(this.u, this.f, this.speed * dt, d);
    // Half a barrel roll about the heading: belly to the wall, then belly to the core.
    const roll = Math.PI * THREE.MathUtils.smoothstep(k, 0.3, 0.85);
    this.up.copy(this.u).negate().applyAxisAngle(this.f, roll);
    this.fwd.copy(this.f);
    this.pos.copy(core.center).addScaledVector(this.u, d);
    this.addRumble(0.5 * dt * 4);
    if (Math.random() < dt * 6) {
      const p = core.worldPos(randomUnit(new THREE.Vector3()), 0, new THREE.Vector3());
      p.sub(core.center).multiplyScalar(core.group.scale.x).add(core.center);
      this.particles.burst(p, core.color, 30, 10, 0.6);
    }
    if (k < 1) return;
    // On the core.
    this.phase = 'core';
    this.alt = altEnd;
    this.vAlt = 0;
    core.worldPos(this.u, this.alt, this.pos);
    core.upAt(this.u, this.up);
    this.strikeCd = 4;
    this.invuln = 0; // the turn-over's cover ends; landing gives its own
    this.enterWorld(core);
    const g = core.worldPos(this.u, 0.2, new THREE.Vector3());
    this.blasts.ring(g, this.u, core.color, 60, 1.4);
    this.blasts.ring(g, this.u, 0xffffff, 30, 0.9, 0.1);
    this.addShake(0.5);
    this.headline('Core', F.core.color);
    this.radio.say('Core. Break the lattice.');
    // The Lattice, hanging over the core a way ahead of you.
    const at = this.u.clone(), f = this.f.clone();
    moveAlong(at, f, 80, core.radius);
    this.lattice?.dispose();
    this.lattice = new Lattice(this.scene, core, this.particles, this.latticeHost, at);
  }

  /** A hit on something in the boss fight that hurt it: a hard white spark where it landed, and a crunch. */
  private bossHitAt = 0;
  private bossStruck(at: THREE.Vector3, loss: number, core: boolean) {
    this.audio.bossHit(loss, core, this.at(at, 2.4));
    // Auto-fire lands dozens a second: a spark every so often reads as a stream of them.
    const now = performance.now();
    if (now - this.bossHitAt < 55) return;
    this.bossHitAt = now;
    this.blasts.flash(at, 0xffffff, core ? 6 : 4.5, 0.12);
    this.blasts.shell(at, 0xff2d6a, core ? 4 : 2.6, 0.2);
  }

  /** What the Lattice can ask of the game. */
  private latticeHost = {
    hurt: () => { if (this.canBeHurt) this.hurt(); },
    shout: (text: string) => this.shout(text),
    strike: (u: THREE.Vector3, src: THREE.Vector3, T: number, r: number) => {
      this.strikes.add(this.fight!.core, u, src, T, r, 0xff3d5a);
    },
    clearStrikes: () => this.strikes.clear(),
    struck: (at: THREE.Vector3, loss: number, core: boolean) => this.bossStruck(at, loss, core),
    blocked: (at: THREE.Vector3) => this.audio.shield(0.45, this.at(at, 1.8)),
    locked: (u: THREE.Vector3) => {
      const core = this.fight!.core;
      this.audio.lanceLock();
      const g = core.worldPos(u, 0.3, new THREE.Vector3());
      this.blasts.ring(g, core.upAt(u, new THREE.Vector3()), 0xffffff, 12, 0.35);
    },
    cracked: (n: number, at: THREE.Vector3) => {
      this.audio.lensCrack(n, this.at(at, 1.5));
      this.blasts.flash(at, 0xffffff, 12, 0.2);
      this.blasts.shell(at, 0xffcf5a, 9, 0.35);
      this.addShake(0.15);
    },
    staggered: (at: THREE.Vector3) => {
      this.audio.chargeCut();
      this.audio.stagger(this.at(at, 1.6));
      this.blasts.flash(at, 0xffffff, 26, 0.35);
      this.blasts.shell(at, 0xffcf5a, 18, 0.6);
      this.addShake(0.4);
      this.slowmo = Math.max(this.slowmo, 0.2);
      this.bloomBoost = Math.max(this.bloomBoost, 0.3);
    },
    broke: (at: THREE.Vector3, pts: number, big: boolean) => {
      const c = new THREE.Color(0xff3d5a);
      this.blasts.flash(at, 0xffffff, big ? 40 : 16, 0.4);
      this.blasts.shell(at, c, big ? 30 : 10, 0.6);
      this.particles.burst(at, c, big ? 300 : 120, big ? 36 : 22, 1);
      this.audio.bigBoom(this.at(at, 1.5), [146.8, 174.6, 220, 261.6]);
      this.addShake(big ? 0.8 : 0.4);
      this.bloomBoost = Math.max(this.bloomBoost, big ? 0.7 : 0.35);
      this.slowmo = Math.max(this.slowmo, big ? 0.6 : 0.25);
      this.score += pts;
      this.hud.callout(`+${pts}`, at);
    },
    charge: (T: number, at: THREE.Vector3) => this.audio.strikeCharge(T, this.at(at)),
    slam: (at: THREE.Vector3) => {
      const core = this.fight!.core;
      const n = core.upAt(tmp.copy(at).sub(core.center).normalize(), tmp2);
      this.blasts.ring(at, n, 0xf0e6ff, 40, 0.9);
      this.blasts.ring(at, n, 0xffffff, 18, 0.5);
      this.blasts.flash(at, 0xf0e6ff, 30, 0.4);
      this.audio.strikeLand(this.at(at, 1.6));
      this.addShake(Math.max(0.2, 0.8 - this.pos.distanceTo(at) / 150));
      this.addRumble(0.8);
    },
    fire: (u: THREE.Vector3, dir: THREE.Vector3, alt: number, speed: number) => this.field.fireFrom(-9000, u, dir, alt, { speed }),
    stageDown: (next: number, at: THREE.Vector3) => {
      this.blasts.flash(at, 0xffffff, 60, 0.8);
      this.blasts.shell(at, 0xf0e6ff, 40, 1.2);
      this.hud.flash('#ffffff', 0.25, 0.6);
      this.addRumble(1.2);
      this.slowmo = Math.max(this.slowmo, 0.8);
      this.shout(next === 1 ? 'ARMS DOWN · THE SHELL WAKES' : 'SHELL BROKEN · THE CORE IS BARE', 2.6);
      this.radio.say(next === 1 ? 'Arms down. Break the shell.' : 'Shell down. Hit the core.');
    },
    dead: (at: THREE.Vector3) => this.latticeDead(at),
  };

  /** The Lattice's core breaks: it comes apart over you, the core with it, then the stage is clear. */
  private latticeDead(at: THREE.Vector3) {
    const b = this.fight!.core;
    const c = b.color;
    this.phase = 'dying';
    this.strikes.clear();
    // (Called from inside the shot loop: clear the field once it's finished.)
    this.beats.push({ t: 0, fn: () => {
      this.field.clear();
      this.clearBullets();
    } });
    this.invuln = 99;
    this.slowmo = 0.9;
    this.hud.flash('#ffffff', 0.4, 0.9);
    for (let i = 0; i < 3; i++) this.blasts.shell(at, i === 1 ? 0xffffff : 0xff3d5a, 20 + i * 18, 1 + i * 0.4, i * 0.15);
    for (let i = 0; i < 14; i++) {
      this.beats.push({ t: 0.5 + i * 0.18, fn: () => {
        const u = this.u.clone().add(randomUnit(new THREE.Vector3()).multiplyScalar(0.9)).normalize();
        const p = b.worldPos(u, 0.2, new THREE.Vector3());
        const n = b.upAt(u, new THREE.Vector3());
        this.blasts.pillar(p, n, i % 3 ? c : 0xffffff, 80, 3, 1);
        this.blasts.ring(p, n, c, 16, 0.8);
        this.particles.burst(p, c, 80, 24, 1);
        this.audio.kill(1, i, this.at(p, 1.5));
        this.addShake(0.4);
        this.addRumble(0.5);
      } });
    }
    this.beats.push({ t: 3.4, fn: () => this.win() });
  }

  private nearestGate() {
    let best: (typeof this.gates)[number] | null = null;
    let bestDot = -2;
    for (const g of this.gates) {
      if (g.wake > 0) continue;
      const d = this.u.dot(g.axis);
      if (d > bestDot) { bestDot = d; best = g; }
    }
    return best && bestDot > Math.cos(THREE.MathUtils.degToRad(CFG.transfer.windowAngleDeg) * 1.6) ? best : null;
  }

  /** Gates turn to face you and throb; new ones open up from nothing. */
  private updateGates(dt: number) {
    const t = performance.now() / 1000;
    for (const g of this.gates) {
      g.wake = Math.max(0, g.wake - dt);
      const open = 1 - THREE.MathUtils.smoothstep(g.wake, 0, CFG.transfer.gateWake);
      // Face the ship across the surface: normal is the horizontal direction from gate to ship.
      const n = tmp.copy(this.pos).sub(g.center);
      n.addScaledVector(g.axis, -n.dot(g.axis));
      if (n.lengthSq() < 1e-6) n.copy(tangentToward(g.axis, this.f, tmp2));
      n.normalize();
      const right = tmp2.crossVectors(g.axis, n).normalize();
      g.hoop.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, g.axis, n));
      g.hoop.rotateZ(t * 0.8);
      g.hoop.scale.setScalar(Math.max(0.01, open) * (1 + Math.sin(t * 4) * 0.05));
      g.glow.material.opacity = open * (0.18 + 0.1 * Math.sin(t * 3));
    }
  }

  private buildWindow(link: Link) {
    const b = this.current;
    const axis = windowAxis(b, link.to);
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
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    if (link.open) {
      const mat = new THREE.LineBasicMaterial({ color: link.to.color, transparent: true, opacity: 0.8 });
      this.beacon.add(new THREE.LineLoop(geo, mat));
      const beam = [axis.clone().multiplyScalar(b.radius), axis.clone().multiplyScalar(b.radius + b.altMax * 3)];
      this.beacon.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(beam), mat));
      this.buildGate(link, axis);
      if (!link.to.visited) this.buildRouteGlow(link, axis, geo);
    } else {
      const mat = new THREE.LineDashedMaterial({ color: link.to.color, transparent: true, opacity: 0.35, dashSize: 2, gapSize: 3 });
      const line = new THREE.LineLoop(geo, mat);
      line.computeLineDistances();
      this.beacon.add(line);
    }
  }

  // ---------------------------------------------------------------- structures & bombs

  private explode(at: THREE.Vector3) {
    const R = CFG.bomb.radius;
    const u = tmp;
    this.current.locate(at, u);
    const ground = this.current.worldPos(u, 0.15, new THREE.Vector3());
    const n = this.current.upAt(u, tmp3);
    this.blasts.flash(at, 0xfff0b0, R * 3.2, 0.4);
    this.blasts.shell(at, COL.bomb, R, 0.45);
    this.blasts.ring(ground, n, COL.bomb, R * 2, 0.6);
    this.blasts.ring(ground, n, 0xffffff, R * 1.2, 0.35, 0.05);
    this.blasts.debris(at, n, COL.bomb, 6, 16, 0.4);
    this.particles.burst(at, COL.bomb, 140, 26, 0.9);
    this.particles.burst(at, new THREE.Color(0xffffff), 40, 12, 0.4);
    this.addShake(0.45);
    this.bloomBoost = Math.max(this.bloomBoost, 0.5);
    this.audio.bombBoom(this.at(at));
    this.structs.blast(this.current, at, R);
    this.field.blast(at, R * 1.4);
    if (this.lattice && this.current === this.fight?.core) this.lattice.splash(at, R, 12);
  }

  private addRumble(amount: number) {
    this.rumble = Math.min(1.5, Math.max(this.rumble, amount));
  }

  private addShake(amount: number) {
    // Callers scale by distance; the cap keeps stacked blasts from going wild.
    this.shake = Math.min(2.5, this.shake + amount);
  }

  /** Staged blast for destroyed structures; keys get the full set-piece. */
  private structureBlast(s: Structure, at: THREE.Vector3) {
    const b = this.current;
    const n = b.upAt(s.u, new THREE.Vector3());
    const ground = b.worldPos(s.u, 0.2, new THREE.Vector3());
    const near = Math.max(0, 1 - at.distanceTo(this.pos) / 120);
    if (s.kind === 'key') {
      const c = s.link ? s.link.to.color.getHex() : 0xffffff;
      this.blasts.flash(at, 0xffffff, 26, 0.4);
      this.blasts.flash(at, c, 24, 1.1, 0.08);
      this.blasts.pillar(ground, n, c, 220, 4, 1.6);
      this.blasts.pillar(ground, n, 0xffffff, 220, 1.4, 0.9);
      this.blasts.shell(at, 0xffffff, 16, 0.6);
      this.blasts.shell(at, c, 26, 1.1, 0.1);
      for (let i = 0; i < 3; i++) this.blasts.ring(ground, n, i === 0 ? 0xffffff : c, 35 + i * 25, 1 + i * 0.25, i * 0.14);
      this.blasts.debris(at, n, c, 26, 30, 0.9);
      this.particles.burst(at, new THREE.Color(c), 380, 40, 1.8);
      this.particles.burst(at, new THREE.Color(0xffffff), 50, 22, 0.6);
      this.addShake(1.8 * Math.max(0.4, near));
      this.addRumble(1.2 * Math.max(0.5, near));
      this.slowmo = 0.7;
      // Bloom is what blinds when you're right on top of it, so it backs off up close.
      this.bloomBoost = THREE.MathUtils.lerp(0.6, 0.3, near);
      return;
    }
    if (s.kind === 'pylon') return;
    const c = s.base.getHex();
    this.blasts.flash(at, c, 14, 0.35);
    this.blasts.shell(at, c, 5, 0.4);
    this.blasts.ring(ground, n, c, 9, 0.5);
    this.blasts.debris(at, n, c, 8, 18, 0.5);
    this.addShake(0.35 * near);
    this.bloomBoost = Math.max(this.bloomBoost, 0.3);
  }

  /** Shield struck: a ripple on the dome where it hit, brighter and wider for bombs. */
  private shieldRippleAt = 0;
  private onShieldHit(key: Structure, at: THREE.Vector3, n: THREE.Vector3, k: number) {
    this.audio.shield(k, this.at(at));
    const c = key.base.getHex();
    const now = performance.now();
    if (k >= 1) {
      this.blasts.ring(at, n, c, 7, 0.5);
      this.blasts.flash(at, 0xffffff, 6, 0.25);
      this.addShake(0.25);
      return;
    }
    // Auto-fire lands a shot every ~80 ms; a ripple per shot reads as one shimmering patch.
    if (now - this.shieldRippleAt < 60) return;
    this.shieldRippleAt = now;
    this.blasts.ring(at, n, c, 1.8, 0.28);
    this.blasts.flash(at, c, 2.2, 0.12);
  }

  private onShieldDown(key: Structure) {
    const b = this.current;
    const at = b.worldPos(key.u, key.height * 0.5, new THREE.Vector3());
    this.audio.shatter(this.at(at));
    const c = key.base;
    this.blasts.shell(at, c, key.height * 1.6, 0.6);
    this.blasts.ring(b.worldPos(key.u, 0.2, new THREE.Vector3()), key.u, c, 30, 0.8);
    this.particles.burst(at, c, 120, 18, 0.9);
    this.bloomBoost = Math.max(this.bloomBoost, 0.3);
    if (key.kind === 'key') {
      const to = key.link ? `${key.link.to.name} ` : '';
      this.shout(`${to}SHIELD DOWN`);
      this.radio.say(`${to}shield down.`);
    } else if (key.kind === 'master') {
      this.shout('MASTER KEY EXPOSED');
      this.radio.say('Master key exposed.');
    }
  }

  private onStructureDestroyed(s: Structure, at: THREE.Vector3) {
    this.structureBlast(s, at);
    const big = s.kind === 'key' || s.kind === 'master' || s.kind === 'anchor';
    if (big) this.audio.bigBoom(this.at(at, 1.5), s.kind === 'key' ? [220, 261.6, 329.6, 392] : [146.8, 174.6, 220, 261.6]);
    else if (s.kind !== 'pylon') this.audio.kill(s.kind === 'flak' || s.kind === 'cache' ? 0.6 : 0.45, 0, this.at(at));
    if (s.kind === 'turret' || s.kind === 'flak') this.field.cancelBullets(-s.id, at);
    if (s.kind === 'pylon') return;
    this.drop(s.kind, at);
    const pts = { turret: 150, depot: 100, key: 1000, flak: 250, hatch: 500, cache: 300, beacon: 0, master: 5000, anchor: 2000 }[s.kind] ?? 0;
    this.score += pts;
    if (pts) this.hud.callout(`+${pts}`, at, { small: pts < 1000 });
    if (s.kind === 'depot') {
      const before = this.bombs;
      this.bombs = Math.min(CFG.bomb.max, this.bombs + CFG.bomb.perDepot);
      this.bombsGained(this.bombs - before);
    }
    if (s.kind === 'hatch') {
      const hole = this.current.holes.find((h) => h.hatch === s);
      if (hole) {
        hole.open = true;
        this.buildHole(this.current, hole);
        const g = this.current.worldPos(s.u, 0.2, new THREE.Vector3());
        this.blasts.pillar(g, s.u, hole.to.color, 120, 2.5, 1.2);
        this.blasts.ring(g, s.u, hole.to.color, 30, 1);
        this.particles.burst(at, hole.to.color, 200, 20, 1.2);
        this.addRumble(0.8);
      }
    }
    if (s.kind === 'master' && this.current.ring) this.clearRing(this.current.ring);
    if (s.kind === 'anchor') this.anchorDown(s);
    if (s.kind === 'key' && s.link) {
      s.link.open = true;
      this.buildBeacon();
      this.radar.setBody(this.current);
      this.headline(`${s.link.to.name} open`);
      this.radio.say(`${s.link.to.name} open.`);
    }
  }

  // ---------------------------------------------------------------- transit

  /** Everything on the surface stops when you leave it, by warp or by hole. */
  private leaveSurface(target: Body) {
    this.clearField();
    this.charge = 0;
    this.hud.pointers([]);
    this.beacon.visible = false;
    this.radar.setBody(target);
    this.tfx.hideCharge();
    this.lastWin = 'none';
  }

  /**
   * Drop through a hole in the shell. The rail dips into the hole and corkscrews down through the crust
   * (one turn, rolling over as it goes, so you come out the right way up on the far face), then pulls out
   * level and carries on the way you were heading. Punching through each face is a set-piece.
   */
  private startDive(hole: Hole) {
    const from = this.current;
    const to = hole.to;
    this.leaveSurface(to);
    const up0 = this.up.clone();
    const f0 = this.f.clone();
    const u0 = this.u.clone();
    // Surface direction `s` units on along the heading from where you are.
    const axis = new THREE.Vector3().crossVectors(u0, f0).normalize();
    const along = (s: number) => u0.clone().applyAxisAngle(axis, s / from.radius);
    const { uB, alt } = this.clearArrival(to, u0, axis, 60);

    // Corkscrew: one turn round a column just ahead, starting and ending on your line, sinking from the
    // near face to the far one. The turn is to the side, starting out along your heading.
    const HELIX = 6;
    const cu = along(5);
    const e1 = tangentToward(cu, f0, new THREE.Vector3());
    const e2 = new THREE.Vector3().crossVectors(e1, from.upAt(cu, new THREE.Vector3())).normalize();
    const r0 = from.orbit(0), r1 = to.orbit(0);
    const pts: THREE.Vector3[] = [this.pos.clone(), from.worldPos(along(2.5), 1, new THREE.Vector3())];
    const N = 14;
    const first = pts.length;
    for (let i = 0; i <= N; i++) {
      const th = (i / N) * Math.PI * 2;
      const off = e1.clone().multiplyScalar(Math.sin(th) * HELIX).addScaledVector(e2, (1 - Math.cos(th)) * HELIX);
      const dir = cu.clone().multiplyScalar(r0).add(off).normalize();
      pts.push(dir.multiplyScalar(THREE.MathUtils.lerp(r0, r1, i / N)).add(from.center));
    }
    const last = pts.length - 1;
    const fArr = tangentToward(uB, f0, new THREE.Vector3());
    const p3 = to.worldPos(uB, alt, new THREE.Vector3());
    pts.push(to.worldPos(along(14), 1.5, new THREE.Vector3()), to.worldPos(along(30), alt * 0.6, new THREE.Vector3()));
    pts.push(p3.clone().addScaledVector(fArr, -10), p3);
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
    const rail = new Rail(curve, up0, to.center, {
      arrivalSign: to.sign,
      roll: [first / (pts.length - 1), last / (pts.length - 1)],
    });
    const ramp = 30;
    const tunnel = new WarpTunnel(rail, to.color.clone().lerp(WHITE_C, 0.45), { radius: 2.8, neck: 1.6, ramp: 10, gap: 14, speed: 140, hoops: 2, fade: [8, 40] });
    this.scene.add(tunnel.group);
    const events: { at: number; fn: () => void }[] = [];
    this.transit = { kind: 'hole', rail, from, target: to, ramp, strafe: 0, dist: 0, speed: this.speed, startSpeed: this.speed,
      endSpeed: CFG.ship.speed, ox: 0, oy: 0, vx: 0, vy: 0, rocks: [], rings: [], tunnels: [tunnel], events };

    // Punch-throughs: where the rail crosses the near face, and where it breaks out of the far one.
    let inside = false;
    const dIn = rail.distWhere((p) => from.locate(p) < 0);
    const dOut = rail.distWhere((p) => (inside ||= from.locate(p) < 0) && to.locate(p) > 0);
    const punch = (body: Body, big: boolean) => () => {
      const u = new THREE.Vector3();
      body.locate(this.pos, u);
      const g = body.worldPos(u, 0.1, new THREE.Vector3());
      const c = to.color;
      // A ripple racing out across the face you've just broken, a spray of sparks, a kick of FOV.
      this.blasts.ring(g, u, c, big ? 55 : 40, 0.9);
      this.blasts.ring(g, u, 0xffffff, big ? 16 : 12, 0.35, 0.04);
      this.particles.burst(g, c, big ? 120 : 70, 22, 0.7);
      this.particles.burst(g, new THREE.Color(0xffffff), 30, 14, 0.35);
      this.hud.flash('#ffffff', big ? 0.18 : 0.12, 0.2);
      this.fovKick = big ? 16 : 10;
      this.addShake(big ? 0.6 : 0.4);
      this.bloomBoost = Math.max(this.bloomBoost, big ? 0.3 : 0.2);
      this.audio.punch(big);
    };
    if (dIn >= 0) events.push({ at: dIn, fn: punch(from, false) });
    if (dOut >= 0) events.push({ at: dOut, fn: punch(to, true) });

    const g = from.worldPos(hole.u, 0.2, new THREE.Vector3());
    this.blasts.ring(g, hole.u, to.color, 14, 0.5);
    this.particles.burst(this.pos, to.color, 60, 10, 0.6);
    this.bloomBoost = Math.max(this.bloomBoost, 0.3);
  }

  /**
   * Where to come out on `to`: surface direction `out` swung `ahead` units on about `axis` (the way you were heading), a
   * third of the way up the band. If something stands there, try other headings round the spot.
   */
  private clearArrival(to: Body, out: THREE.Vector3, axis: THREE.Vector3, ahead: number) {
    const probe = new THREE.Vector3();
    const alt = THREE.MathUtils.lerp(to.altMin, to.altMax, 0.35);
    let uB = new THREE.Vector3();
    for (let i = 0; i < 12; i++) {
      // 0, +30°, -30°, +60°, ...: nearest to straight ahead first.
      const a = Math.ceil(i / 2) * (i % 2 ? 1 : -1) * (Math.PI / 6);
      const ax = axis.clone().applyAxisAngle(out, a);
      uB = out.clone().applyAxisAngle(ax, ahead / to.radius);
      to.worldPos(uB, alt, probe);
      if (!this.structs.inside(to, probe, 4)) break;
    }
    return { uB, alt };
  }

  /** Test jump: open every route (keys and guards gone), land on Crown by its ring, or go straight down the slide. */
  /** Test jump: straight onto the chamber wall inside Kettle, every route open; `core` skips to phase 2. */
  private debugFight(core: boolean) {
    if (!this.startJump()) return;
    const F = this.fight!;
    for (const b of this.bodies) for (const l of b.links) l.open = true;
    this.clearField();
    this.u.copy(F.anchors[0].u).applyAxisAngle(new THREE.Vector3(1, 0, 0), 60 / F.chamber.radius);
    tangentToward(this.u, F.anchors[0].u, this.f);
    this.alt = 6;
    F.chamber.worldPos(this.u, this.alt, this.pos);
    this.bombs = CFG.bomb.max;
    this.enterWorld(F.chamber);
    this.startFight();
    if (!core) return;
    for (const a of F.anchors) {
      a.alive = false;
      F.chamber.group.remove(a.mesh);
      if (a.tether) F.chamber.group.remove(a.tether);
    }
    F.shield.visible = false;
    this.startFlip();
  }

  /**
   * Whether a test jump can go from here (not from a warp, or once the game's over). Out of the fight inside
   * Kettle, the worlds are built afresh, so the fight's whole again next time.
   */
  private startJump() {
    if (this.transit || this.ended) return false;
    if (this.phase === 'off') return true;
    this.stopFight();
    this.current = this.loadWorld();
    this.shownKey = '';
    this.invuln = 0;
    return true;
  }

  /** The test-jump keys (see the constructor). */
  private debugKey(code: string) {
    const i = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6'].indexOf(code);
    if (i >= 0) this.debugPlanet(['Kettle', 'Halo', 'Mire', 'Hollow', 'Vane', 'Crown'][i]);
    if (code === 'Digit7') this.debugJump(true);
    if (code === 'Digit8') this.debugFight(false);
    if (code === 'Digit9') this.debugFight(true);
    // 0, on the core: break the Lattice's current stage.
    if (code === 'Digit0' && this.phase === 'core') this.lattice?.skipStage();
  }

  /** Test: fully loaded. Weapons to the cap (a mixed build, as drops would give), full hull and bombs. */
  private loadUp() {
    for (let m = this.loadout.pick(); m; m = this.loadout.pick()) this.loadout.add(m);
    this.hull = CFG.ship.hull;
    this.bombs = CFG.bomb.max;
    this.shout('LOADED');
  }

  /** Test jump: straight onto a world by name, every route open, nothing else changed. */
  private debugPlanet(name: string) {
    if (this.current.name === name || !this.startJump()) return;
    const b = this.bodies.find((o) => o.name === name)!;
    for (const o of this.bodies) for (const l of o.links) l.open = true;
    this.clearField();
    this.current = b;
    // Somewhere on the world, heading off along it.
    this.u.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    tangentToward(this.u, new THREE.Vector3(0, 1, 0), this.f);
    this.alt = THREE.MathUtils.clamp(6, b.altMin, b.altMax);
    this.vAlt = 0;
    b.worldPos(this.u, this.alt, this.pos);
    this.updateBeacons();
    this.bombs = CFG.bomb.max;
    this.enterWorld(b);
    this.headline(b.name, b.color);
  }

  private debugJump(slide: boolean) {
    if (!this.startJump()) return;
    for (const b of this.bodies) {
      for (const l of b.links) {
        l.open = true;
        for (const s of [l.key, ...(l.key?.guards ?? [])]) {
          if (!s?.alive) continue;
          s.alive = false;
          b.group.remove(s.mesh);
        }
      }
    }
    const crown = this.bodies.find((o) => o.ring)!;
    const ring = crown.ring!;
    this.clearField();
    this.current = crown;
    crown.visited = true;
    // Just off the pole, at the top of the band (where the final gate floats), or out by the ring.
    const side = tangentToward(ring.axis, new THREE.Vector3(0, 1, 0), new THREE.Vector3());
    const pivot = new THREE.Vector3().crossVectors(ring.axis, side).normalize();
    this.u.copy(ring.axis).applyAxisAngle(pivot, slide ? 6 / crown.radius : ring.angle + 30 / crown.radius);
    tangentToward(this.u, ring.axis, this.f);
    this.alt = slide ? crown.altMax - 1.7 : 6;
    crown.worldPos(this.u, this.alt, this.pos);
    this.updateBeacons();
    this.bombs = CFG.bomb.max;
    if (slide) {
      this.buildBeacon();
      this.startSlide();
    } else this.enterWorld(crown);
  }

  /**
   * Structures are drawn only on the world you're on, and the one a warp is taking you to: from
   * anywhere else they're a few pixels at most, and drawing every world's costs over a thousand draw calls.
   */
  private showStructures() {
    const a = this.current;
    const b = this.bound;
    const key = `${a.name}>${b.name}`;
    if (key === this.shownKey) return;
    this.shownKey = key;
    for (const o of this.bodies) {
      // From the chamber wall, the core at the centre (small, till it grows).
      const on = o === a || o === b || (a.inverted && o === a.interior);
      for (const s of o.structures) s.mesh.visible = on;
      if (o.ring) o.ring.line.visible = on;
      for (const s of o.structures) if (s.tether && s.kind === 'beacon') s.tether.visible = on;
    }
  }

  /**
   * You're on `b` from here, by whatever way you came: its gates, radar and enemies start, with a moment's cover
   * to get your bearings. Place the ship (u, f, alt, pos) first: the enemies come in around it.
   */
  private enterWorld(b: Body) {
    this.current = b;
    b.visited = true;
    this.buildBeacon();
    this.radar.setBody(b);
    this.invuln = Math.max(this.invuln, CFG.ship.respawnInvuln);
    this.enterField(b);
  }

  /** Start a world's enemies (a hollow's carrying what's left of its powerups); a hollow's bomb drops are laid out. */
  private enterField(b: Body) {
    this.field.system = this.bodies;
    this.field.enter(b, b.roster, this.playerView, b.prizes);
    // Bomb drops: restocked every time you come in.
    for (const u of b.bombSpots) this.pickups.spawn(b, b.worldPos(u, (b.altMin + b.altMax) * 0.5, new THREE.Vector3()), 'bomb', true, HOLLOW_BOMBS);
  }

  /** Tunnels flown, kept to show on the pause map. */
  private trail: WarpTunnel[] = [];
  private shouts!: Announcer;
  /** 0..1 how far the slide has taken the controls to level you off at its end. */
  private levelOut = 0;
  private clearTrail() {
    for (const t of this.trail) { this.scene.remove(t.group); t.dispose(); }
    this.trail = [];
  }

  private disposeTransit(tr: Transit) {
    tr.haz?.dispose();
    for (const r of tr.rocks) this.scene.remove(r.mesh);
    for (const r of tr.rings) this.scene.remove(r.mesh);
    for (const p of tr.pods ?? []) this.scene.remove(p.mesh);
    for (const t of tr.tunnels) {
      this.scene.remove(t.group);
      t.dispose();
    }
  }

  /**
   * Through Crown's final gate: the slide home. A long chute back to Kettle by way of Vane, Halo and Mire,
   * one long corkscrew, with powerups spaced along it among the rocks and hazards.
   */
  private startSlide() {
    const crown = this.current;
    const by = (n: string) => this.bodies.find((o) => o.name === n)!;
    const kettle = by('Kettle');
    const into = this.fight!.chamber;
    this.leaveSurface(into);
    this.audio.launch();
    this.gateStreak = 0;
    const c = new THREE.Color(0xffffff);
    this.blasts.flash(this.pos, 0xffffff, 24, 0.7);
    this.blasts.shell(this.pos, 0xffffff, 14, 0.7);
    this.blasts.shell(this.pos, crown.color, 26, 1, 0.08);
    this.particles.burst(this.pos, c, 200, 30, 1.2);
    this.hud.flash('#ffffff', 0.3, 0.6);
    this.addShake(0.7);
    this.addRumble(1);
    this.bloomBoost = 0.7;

    const sl = buildSlide(crown, crown.ring!.axis, this.pos.clone(), this.f.clone(), crown.upAt(this.u, new THREE.Vector3()), kettle, [by('Vane'), by('Halo'), by('Mire')], into);
    const T = CFG.transfer;
    const tr: Transit = { kind: 'slide', rail: sl.rail, from: crown, target: into, ramp: T.rampDist, strafe: T.strafeRadius, dist: 0, speed: this.speed, startSpeed: this.speed,
      endSpeed: CFG.ship.speed, ox: 0, oy: 0, vx: 0, vy: 0, rocks: [], rings: [], tunnels: sl.tunnels, slide: sl, pods: [], events: [],
      wall: { th: -Math.PI / 2, h: T.slideHMin + 1, vth: 0, vh: 0 } };
    // Nothing standing where you come out on the chamber wall.
    for (const st of into.structures) {
      if (!st.alive || st.kind === 'anchor' || into.arc(st.u, sl.arrivalU) > 22) continue;
      st.alive = false;
      into.group.remove(st.mesh);
    }
    // Punching in: through Kettle's shell, then out of the crust onto the chamber wall.
    let crossed = false;
    const dShell = sl.rail.distWhere((p) => (crossed ||= kettle.locate(p) < 30) && kettle.locate(p) < 0);
    const dWall = sl.rail.distWhere((p) => crossed && into.locate(p) > 0);
    if (dShell >= 0) tr.events!.push({ at: dShell, fn: () => this.punch(kettle, kettle.color, true) });
    if (dWall >= 0) tr.events!.push({ at: dWall, fn: () => this.punch(into, new THREE.Color(0xff8a3a), false) });
    for (const t of tr.tunnels) this.scene.add(t.group);

    const fr = newFrame();
    // Everything sits round the wall: anywhere round the tube, at a height you can reach.
    const anyTh = () => Math.random() * Math.PI * 2;
    const H = (lo: number, hi: number) => THREE.MathUtils.lerp(T.slideHMin + lo, T.slideHMin + hi, Math.random());
    const gate = (d: number) => {
      const th = anyTh(), h = H(2.5, 6.5);
      const pos = wallPoint(sl, d, th, h);
      const mesh = ringMesh(2.6);
      mesh.position.copy(pos);
      sl.rail.frameAt(d, fr);
      orient(mesh, fr.up, fr.tan);
      this.scene.add(mesh);
      tr.rings.push({ dist: d, pos, radius: 2.6, passed: false, mesh, at: { th, h } });
    };
    const rock = (d: number) => {
      const radius = 1 + Math.random() * 1.8;
      const pos = wallPoint(sl, d, anyTh(), H(-0.5, 4));
      const mesh = rockMesh(radius);
      mesh.position.copy(pos);
      this.scene.add(mesh);
      tr.rocks.push({ pos, radius, spin: randomUnit(new THREE.Vector3()).multiplyScalar(1 + Math.random() * 2), mesh });
    };
    const pod = (d: number, kind: PickupKind) => {
      const th = anyTh(), h = H(1, 3);
      const pos = wallPoint(sl, d, th, h);
      const info = PICKUP_INFO[kind];
      const pm = pickupMesh(kind);
      const mesh = pm.root;
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: info.color, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }));
      glow.scale.setScalar(6 / 1.4); // the root is scaled 1.4 (see the pod loop)
      mesh.add(glow);
      mesh.position.copy(pos);
      this.scene.add(mesh);
      tr.pods!.push({ pos, kind, mesh, pm, age: Math.random() * 5, taken: false, at: { d, th, h } });
    };
    const mod = () => this.loadout.pick();
    // One run along the coil, thickening steadily the further you go: score gates, a scatter of rocks,
    // turrets on the wall and turning barrier rings, with powerups spaced along it.
    const haz = new TubeHazards(this.scene, this.particles, sl, (at) => this.audio.enemyShot(false, this.at(at)));
    tr.haz = haz;
    const len = sl.rail.length;
    const [a, b] = sl.coil;
    const at = (d: number) => d / len;
    for (let d = a + 60; d < b - 40; d += 110) gate(d);
    // The wall is about three times the old corridor's girth round; twice the rocks (turrets fill the rest).
    for (let d = a; d < b; d += 1 / 0.025) for (let i = 0; i < 2; i++) rock(d + Math.random() * 30);
    for (let d = a + 50; d < b - 30; d += THREE.MathUtils.lerp(150, 80, at(d))) {
      haz.turret(d + Math.random() * 30, anyTh());
      if (Math.random() < at(d)) haz.turret(d + Math.random() * 30, anyTh());
    }
    for (let d = a + 160; d < b - 80; d += THREE.MathUtils.lerp(420, 260, at(d))) {
      const k = at(d);
      // Tall bands want threading; low ones can be hopped.
      const tall = Math.random() < 0.5;
      haz.barrier(d, tall ? T.slideHMax + 2 : 4.5, THREE.MathUtils.lerp(80, 55, k), (Math.random() < 0.5 ? -1 : 1) * THREE.MathUtils.lerp(0.3, 0.8, k));
    }
    // Powerups: weapons (bombs once every weapon's full), with hull and a bomb partway, evenly along.
    const weapon = (): PickupKind => mod() ?? 'bomb';
    const rewards: PickupKind[] = [weapon(), weapon(), 'hull', weapon(), 'bomb', weapon(), 'hull'];
    rewards.forEach((kind, i) => pod(THREE.MathUtils.lerp(a, b, (i + 0.7) / (rewards.length + 0.4)), kind));

    this.transit = tr;
  }

  private startTransit(target: Body) {
    const T = CFG.transfer;
    this.audio.launch();
    this.music?.duck(0.6, 1.5);
    this.gateStreak = 0;
    this.leaveSurface(target);
    // Burn: a flash and shockwave left behind as the ship slingshots off.
    this.blasts.flash(this.pos, target.color, 16, 0.5);
    this.blasts.shell(this.pos, target.color, 12, 0.6);
    this.blasts.shell(this.pos, 0xffffff, 6, 0.35);
    this.blasts.ring(this.current.worldPos(this.u, 0.2, new THREE.Vector3()), this.u, target.color, 40, 1);
    this.particles.burst(this.pos, target.color, 120, 26, 1);
    this.addShake(0.5);
    this.bloomBoost = Math.max(this.bloomBoost, 0.5);

    const p0 = this.pos.clone();
    const uA = this.u.clone();
    const f0 = this.f.clone();
    const L = p0.distanceTo(target.center) * 0.35;

    // Arrive just outside the near-side window (that's where the return route's key fortress
    // stands), swinging past it in roughly the direction you were travelling.
    const near = p0.clone().sub(target.center).normalize();
    const side = tangentToward(near, f0, new THREE.Vector3()).applyAxisAngle(near, (Math.random() - 0.5) * 1.2);
    const swing = THREE.MathUtils.degToRad(T.windowAngleDeg + 14) + Math.random() * 0.15;
    const uB = near.clone().applyAxisAngle(new THREE.Vector3().crossVectors(near, side).normalize(), swing);
    // Come in low, about a third of the way up the band (clear of anything standing there), so you
    // arrive in the action rather than up at the ceiling.
    let arriveAlt = THREE.MathUtils.lerp(target.altMin, target.altMax, 0.35);
    const probe = new THREE.Vector3();
    while (arriveAlt < target.altMax && this.structs.inside(target, target.worldPos(uB, arriveAlt, probe), 2)) arriveAlt += 1;
    const p3 = target.worldPos(uB, Math.min(arriveAlt, target.altMax), new THREE.Vector3());
    // Heading on arrival carries on away from the window.
    const fArr = tangentToward(uB, near.clone().negate(), new THREE.Vector3());

    const p1 = p0.clone().addScaledVector(f0, L * 0.6);
    const p2 = p3.clone().addScaledVector(fArr, -L * 0.75);
    const rail = Rail.bezier(p0, p1, p2, p3, uA, target.center);

    const tr: Transit = { kind: 'warp', rail, from: this.current, target, ramp: T.rampDist, strafe: T.strafeRadius, dist: 0, speed: this.speed, startSpeed: this.speed, endSpeed: CFG.ship.speed, ox: 0, oy: 0, vx: 0, vy: 0, rocks: [], rings: [],
      tunnels: [new WarpTunnel(rail, target.color, { radius: T.strafeRadius + 3, neck: 1.5, ramp: T.rampDist })] };
    for (const t of tr.tunnels) this.scene.add(t.group);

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
  }

  private updateTransit(dt: number) {
    const tr = this.transit!;
    const T = CFG.transfer;
    const inp = this.ctl;

    // Speed eases from launch speed up to cruise, and back down to orbit speed on approach.
    const len = tr.rail.length;
    const inK = THREE.MathUtils.smoothstep(tr.dist, 0, tr.ramp);
    const outK = THREE.MathUtils.smoothstep(tr.dist, len - tr.ramp, len);
    const cruise = tr.kind === 'warp' ? T.railSpeed : tr.kind === 'slide' ? T.railSpeed * 1.3 : 72;
    const targetSpeed = THREE.MathUtils.lerp(THREE.MathUtils.lerp(tr.startSpeed, cruise, inK), tr.endSpeed, outK);
    tr.speed += (targetSpeed - tr.speed) * damp(4, dt);
    const railSpeed = tr.speed;
    tr.dist += railSpeed * dt;
    while (tr.events?.length && tr.dist >= tr.events[0].at) tr.events.shift()!.fn();
    const fr = tr.rail.frameAt(tr.dist, this.frame);
    for (const t of tr.tunnels) t.update(tr.dist, performance.now() / 1000);
    if (tr.wall) for (const t of tr.tunnels) t.setFloor(tr.wall.th);
    const right = this.railRight.crossVectors(fr.tan, fr.up).normalize();

    this.levelOut = 0;
    if (tr.wall && tr.slide) {
      this.wallRide(tr, tr.slide, tr.wall, fr, right, dt);
    } else {
      this.strafeRide(tr, fr, right, dt, inK, outK);
    }
    this.roll += (-inp.steer * (1 - this.levelOut) * CFG.ship.rollMax - this.roll) * damp(8, dt);

    // speed streaks
    for (let i = 0; i < 3; i++) {
      tmp2.copy(randomUnit(new THREE.Vector3())).multiplyScalar(10 + Math.random() * 16).add(this.pos).addScaledVector(fr.tan, 60);
      this.particles.emit(tmp2, fr.tan.clone().multiplyScalar(-railSpeed * 0.6), this.shipHue.clone().multiplyScalar(0.35), 0.5, 0);
    }

    if (inp.fire) this.fireTransit(fr.tan, this.up, tmp3.crossVectors(fr.tan, this.up).normalize(), railSpeed);
    if (tr.haz && tr.wall && tr.haz.update(dt, tr.dist, this.pos, tr.wall.th, tr.wall.h, fr.tan, railSpeed, tr.dist / len) && this.canBeHurt) this.hurt();
    this.transitThings(tr, dt);
  }

  /**
   * The slide: you ride the inside wall of a wide tube. Steer carries you round it (the view turns with
   * you, so the wall is always the floor), climb lifts you off it toward the middle.
   */
  private wallRide(tr: Transit, sl: Slide, w: NonNullable<Transit['wall']>, fr: { pos: THREE.Vector3; tan: THREE.Vector3; up: THREE.Vector3 }, right: THREE.Vector3, dt: number) {
    const T = CFG.transfer;
    const inp = this.ctl;
    const R = radiusAt(sl, tr.dist);
    const k = damp(T.strafeAccel, dt);
    // On the run out the ship is brought back level, onto the floor, whatever you do.
    const len = sl.rail.length;
    const lvl = THREE.MathUtils.smoothstep(tr.dist, len - T.rampDist - 700, len - T.rampDist - 100);
    w.vth += (inp.steer * (1 - lvl) * T.slideWallSpeed - w.vth) * k;
    w.vh += (inp.climb * (1 - lvl) * T.slideClimbSpeed - w.vh) * k;
    w.th += (w.vth / Math.max(4, sl.radius - w.h)) * dt;
    w.h = THREE.MathUtils.clamp(w.h + w.vh * dt, T.slideHMin, T.slideHMax);
    if (lvl > 0) {
      const floor = -Math.PI / 2 + Math.round((w.th + Math.PI / 2) / (Math.PI * 2)) * Math.PI * 2;
      const kk = lvl * damp(2.5, dt);
      w.th += (floor - w.th) * kk;
      w.h += (T.slideHMin + 1 - w.h) * kk;
    }
    this.levelOut = lvl;
    const n = wallDir(fr, w.th, tmp);
    this.pos.copy(fr.pos).addScaledVector(n, Math.max(0, R - w.h));
    this.fwd.copy(fr.tan);
    // Near the necks the wall closes in on the line: ease "up" from the wall's to the rail's.
    const wallK = THREE.MathUtils.smoothstep(R, 4, 12);
    this.up.copy(fr.up).lerp(n.negate(), wallK).normalize();
  }

  /** Star-Fox-style strafing inside a circular corridor around the rail (warps). */
  private strafeRide(tr: Transit, fr: { pos: THREE.Vector3; tan: THREE.Vector3; up: THREE.Vector3 }, right: THREE.Vector3, dt: number, inK: number, outK: number) {
    const T = CFG.transfer;
    const inp = this.ctl;
    const len = tr.rail.length;
    const k = damp(T.strafeAccel, dt);
    tr.vx += (inp.steer * T.strafeSpeed - tr.vx) * k;
    tr.vy += (inp.climb * T.strafeSpeed - tr.vy) * k;
    tr.ox += tr.vx * dt;
    tr.oy += tr.vy * dt;
    // Corridor opens after launch and closes on approach so both ends meet the rail exactly.
    const maxR = tr.strafe * Math.min(inK, 1 - outK);
    // Capture rings start closing well before the corridor does.
    if (tr.kind === 'warp') this.tfx.capture(tr.target, this.pos, THREE.MathUtils.smoothstep(tr.dist, len - tr.ramp * 2.2, len));
    const r = Math.hypot(tr.ox, tr.oy);
    if (r > maxR) {
      const s = maxR / Math.max(r, 1e-6);
      tr.ox *= s;
      tr.oy *= s;
    }

    this.pos.copy(fr.pos).addScaledVector(right, tr.ox).addScaledVector(fr.up, tr.oy);
    this.fwd.copy(fr.tan);
    this.up.copy(fr.up);
  }

  /** Gates, pods and rocks along a transit, and the arrival. */
  private transitThings(tr: Transit, dt: number) {
    for (const ring of tr.rings) {
      ring.mesh.rotateZ(dt * 0.8);
      if (!ring.passed && tr.dist >= ring.dist) {
        ring.passed = true;
        if (this.pos.distanceTo(ring.pos) < ring.radius) {
          this.audio.gate(this.gateStreak++);
          this.score += 250;
          this.particles.burst(ring.pos, COL.ring, 50, 10);
          this.hud.callout('+250', this.pos, { color: '#ffe066', follow: true });
        } else {
          this.gateStreak = 0;
          ring.mesh.visible = false;
        }
      }
    }

    for (const pod of tr.pods ?? []) {
      if (pod.taken) continue;
      // Out here the token turns to face you: a pinwheel in the chase view.
      pod.age += dt;
      posePickup(pod.pm, pod.age, tmp.subVectors(this.camera.position, pod.pos).normalize(), this.camera, PICKUP_INFO[pod.kind].size * 1.4);
      if (this.pos.distanceTo(pod.pos) < 2.8) {
        pod.taken = true;
        this.scene.remove(pod.mesh);
        const c = new THREE.Color(PICKUP_INFO[pod.kind].color);
        this.particles.burst(pod.pos, c, 50, 12, 0.6);
        this.blasts.shell(pod.pos, c, 4, 0.3);
        if (pod.kind === 'bomb') this.supplyAmount = 3;
        this.collect(pod.kind);
      }
    }

    for (let i = tr.rocks.length - 1; i >= 0; i--) {
      const rock = tr.rocks[i];
      rock.mesh.rotation.x += rock.spin.x * dt;
      rock.mesh.rotation.y += rock.spin.y * dt;
      if (this.canBeHurt && this.pos.distanceTo(rock.pos) < rock.radius + 0.8) {
        this.hurt();
        this.destroyRock(i);
      }
    }

    // The capture's reverse whoosh: start it so it peaks as you arrive.
    const left = tr.kind === 'warp' && !tr.swelled ? this.timeLeft(tr) : 99;
    if (left < 1.4 && !tr.swelled) {
      tr.swelled = true;
      this.audio.captureIn(Math.max(0.3, left));
    }
    if (tr.dist >= tr.rail.length) this.arrive();
  }

  private destroyRock(i: number) {
    const tr = this.transit!;
    const rock = tr.rocks[i];
    this.particles.burst(rock.pos, COL.rock, 30, 12);
    this.audio.rockBoom(THREE.MathUtils.clamp(rock.radius / 6, 0.15, 0.5), this.at(rock.pos, 1.2));
    this.scene.remove(rock.mesh);
    tr.rocks.splice(i, 1);
  }

  /** Seconds to the end of the rail, running the speed easing forward (it slows on approach). */
  private timeLeft(tr: Transit) {
    const T = CFG.transfer;
    const len = tr.rail.length;
    if ((len - tr.dist) / Math.max(1, tr.speed) > 4) return 99;
    const cruise = tr.kind === 'warp' ? T.railSpeed : tr.kind === 'slide' ? T.railSpeed * 1.3 : 72;
    let d = tr.dist, v = tr.speed, t = 0;
    const dt = 1 / 60;
    while (d < len && t < 10) {
      const inK = THREE.MathUtils.smoothstep(d, 0, tr.ramp);
      const outK = THREE.MathUtils.smoothstep(d, len - tr.ramp, len);
      const target = THREE.MathUtils.lerp(THREE.MathUtils.lerp(tr.startSpeed, cruise, inK), tr.endSpeed, outK);
      v += (target - v) * damp(4, dt);
      d += v * dt;
      t += dt;
    }
    return t;
  }

  private arrive() {
    const tr = this.transit!;
    const b = tr.target;
    // The slide stays on the pause map once you're through: the way you came.
    if (tr.slide) {
      this.clearTrail();
      this.trail = tr.tunnels.filter((t) => t.group.visible);
      tr.tunnels = tr.tunnels.filter((t) => !this.trail.includes(t));
      for (const t of this.trail) t.group.visible = false;
    }
    this.disposeTransit(tr);
    this.transit = null;
    this.clearBullets();

    this.alt = THREE.MathUtils.clamp(b.locate(this.pos, this.u), b.altMin, b.altMax);
    tangentToward(this.u, this.fwd, this.f);
    this.speed = tr.speed;
    // carry this frame's overshoot past the rail end so there's no stutter
    moveAlong(this.u, this.f, Math.max(0, tr.dist - tr.rail.length), b.orbit(this.alt));
    this.vAlt = THREE.MathUtils.clamp(this.fwd.dot(b.upAt(this.u, tmp)) * tr.speed, -CFG.ship.maxClimbSpeed, CFG.ship.maxClimbSpeed);
    b.worldPos(this.u, this.alt, this.pos);

    this.bombs = Math.max(this.bombs, CFG.bomb.minOnArrival);
    this.enterWorld(b);
    this.tfx.hideCapture();
    if (tr.kind === 'slide') {
      this.startFight();
      return;
    }
    if (tr.kind === 'hole') {
      // The punch-through already made the noise; just the name.
      this.headline(b.name, b.color);
      this.radio.say(b.name);
      return;
    }
    this.headline(b.name, b.color);
    this.radio.say(b.name);
    // Captured: the band rings out across the surface.
    const g = b.worldPos(this.u, 0.2, new THREE.Vector3());
    this.blasts.ring(g, this.u, b.color, 80, 1.6);
    this.blasts.ring(g, this.u, 0xffffff, 45, 1.1, 0.12);
    this.blasts.ring(g, this.u, b.color, 25, 0.8, 0.24);
    this.blasts.shell(this.pos, b.color, 10, 0.5);
    this.particles.burst(this.pos, b.color, 90, 16);
    this.addShake(0.35);
    this.bloomBoost = Math.max(this.bloomBoost, 0.4);
    this.audio.capture();
    this.music?.duck(0.5, 1.2);
  }

  // ---------------------------------------------------------------- bullets

  private addBullet(b: Bullet) {
    this.scene.add(b.mesh);
    this.bullets.push(b);
  }

  /** Everything loose on the world you're leaving: enemies and their shots, yours, bombs and pickups. */
  private clearField() {
    this.field.clear();
    this.clearBullets();
    this.bombSys.clear();
    this.pickups.clear();
  }

  private clearBullets() {
    for (const b of this.bullets) this.scene.remove(b.mesh);
    this.bullets = [];
  }

  private updateBullets(dt: number) {
    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      b.life -= dt;
      if (b.seek) this.home(b, dt);
      if (b.kind === 'surface') {
        moveAlong(b.u, b.f, b.speed * dt, b.body.orbit(b.alt));
        b.body.worldPos(b.u, b.alt, b.mesh.position);
        orient(b.mesh, b.body.upAt(b.u, tmp3), b.f);
      } else if (b.tube && this.transit?.slide) {
        const sl = this.transit.slide, t = b.tube;
        t.d += t.vd * dt;
        t.th += (t.vth / Math.max(4, sl.radius - t.h)) * dt;
        const prev = tmp2.copy(b.pos);
        wallPoint(sl, t.d, t.th, t.h, b.pos);
        b.vel.copy(b.pos).sub(prev).divideScalar(Math.max(dt, 1e-4));
        b.mesh.position.copy(b.pos);
        orient(b.mesh, this.up, tmp2.copy(b.vel).normalize());
      } else {
        b.pos.addScaledVector(b.vel, dt);
        b.mesh.position.copy(b.pos);
        orient(b.mesh, this.up, tmp2.copy(b.vel).normalize());
      }

      let hit = false;
      const p = b.mesh.position;
      if (b.kind === 'surface') {
        const id = this.field.hitTest(p, b.hits, b.pierce > 0);
        if (id) {
          this.splash(b.body, p, b.blast, id);
          if (b.pierce > 0) { b.pierce--; b.hits.add(id); } else hit = true;
        } else if (this.structs.bulletHit(b.body, p)) {
          this.splash(b.body, p, b.blast);
          hit = true;
        } else if (this.lattice && b.body === this.fight?.core && this.lattice.bulletHit(p)) {
          this.splash(b.body, p, b.blast);
          hit = true;
        }
      } else if (this.transit) {
        const pts = this.transit.haz?.hitTest(p) ?? 0;
        if (pts) {
          if (pts > 0) { this.score += pts; this.hud.callout(`+${pts}`, p, { small: true }); this.audio.kill(0.5, 0, this.at(p, 1.3)); }
          else this.audio.tick(this.at(p, 1.3));
          this.splash(null, p, b.blast);
          if (b.pierce > 0) b.pierce--; else hit = true;
        }
        const rocks = this.transit.rocks;
        for (let j = rocks.length - 1; j >= 0 && !hit; j--) {
          if (b.pos.distanceTo(rocks[j].pos) < rocks[j].radius + 0.5) {
            this.score += 50;
            this.hud.callout('+50', rocks[j].pos, { small: true });
            this.destroyRock(j);
            this.splash(null, p, b.blast);
            if (b.pierce > 0) b.pierce--; else hit = true;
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

  /** A hit strips the most recent powerup level first; only an empty stack costs hull. */
  /** Steer a homing shot toward the nearest target. */
  private seekFrame = newFrame();
  private dvRight = new THREE.Vector3();
  private home(b: Bullet, dt: number) {
    if (b.kind === 'surface') {
      if (!this.seekTarget(b.mesh.position, b.f, tmp2)) return;
      const want = tangentToward(b.u, tmp.copy(tmp2).sub(b.mesh.position), tmp3);
      const ang = Math.acos(THREE.MathUtils.clamp(b.f.dot(want), -1, 1));
      const sgn = Math.sign(want.dot(tmp.crossVectors(b.u, b.f)));
      turn(b.u, b.f, sgn * Math.min(ang, b.seek * dt));
      const tAlt = b.body.locate(tmp2);
      b.alt = THREE.MathUtils.clamp(b.alt + (tAlt - b.alt) * damp(5, dt), b.body.altMin * 0.5, b.body.altMax);
    } else if (b.tube && this.transit?.slide) {
      // Tube shots home by swinging round the tube toward the target.
      const t = b.tube, dir = tmp.copy(b.vel).normalize();
      if (!this.seekTarget(b.pos, dir, tmp2)) return;
      const fr = this.transit.slide.rail.frameAt(t.d, this.seekFrame);
      const right = tmp3.crossVectors(fr.tan, fr.up).normalize();
      const lat = right.multiplyScalar(-Math.sin(t.th)).addScaledVector(fr.up, Math.cos(t.th));
      const sp = Math.hypot(t.vd, t.vth);
      const want = THREE.MathUtils.clamp(tmp2.sub(b.pos).dot(lat) * 4, -sp * 0.6, sp * 0.6);
      t.vth += THREE.MathUtils.clamp(want - t.vth, -b.seek * sp * dt, b.seek * sp * dt);
    } else {
      const dir = tmp.copy(b.vel).normalize();
      if (!this.seekTarget(b.pos, dir, tmp2)) return;
      const want = tmp2.sub(b.pos).normalize();
      const ang = Math.acos(THREE.MathUtils.clamp(dir.dot(want), -1, 1));
      if (ang < 1e-4) return;
      const axis = tmp3.crossVectors(dir, want).normalize();
      b.vel.applyAxisAngle(axis, Math.min(ang, b.seek * dt));
    }
  }

  private hurt() {
    if (this.ended) return;
    this.invuln = CFG.ship.invuln;
    // A hit costs the whole of the weapon you picked up last, but for a level thrown clear for you to chase.
    const lost = this.loadout.stripWeapon();
    if (lost) {
      if (this.loadout.spills(lost)) this.spill([lost]);
      // Shielded by a powerup: a flash in that mod's colour, lighter than a hull hit.
      const c = new THREE.Color(PICKUP_INFO[lost].color);
      this.particles.burst(this.pos, c, 60, 14);
      this.blasts.shell(this.pos, c, 4, 0.3);
      this.hud.hit(`#${c.getHexString()}`, 0.45);
      this.addShake(0.6);
      this.announce(`${MOD_NAME[lost]} lost.`);
      this.onHullHit?.(0.75); // the picture takes it too, a little softer than hull damage
      this.audio.hurt(false);
      // That was the last cover over a critical hull: say so, once the loss has been called.
      if (this.hull === 1 && !this.loadout.stack.length) {
        this.beats.push({ t: 1.1, fn: () => {
          if (this.hull !== 1 || this.loadout.stack.length || this.over) return;
          this.shout('HULL CRITICAL');
          this.radio.say('Hull critical.', 'hull');
        } });
      }
      return;
    }
    this.hull -= 1;
    this.onHullHit?.(this.hull > 0 ? 1 : 1.6);
    if (this.hull > 1) {
      this.shout('HULL DAMAGE');
      this.radio.say('Hull damage.', 'hull');
    } else if (this.hull === 1) {
      this.shout('HULL CRITICAL');
      this.radio.say('Hull critical.', 'hull');
    } else {
      // Held for the whole of what follows: the pull-away after a ship lost, or the game over.
      // In red: the camera's pulling away over the world, and its own colour would vanish into it.
      this.shouts.show('HULL BREACH', COL.hurt, 1, this.lives <= 1 ? CFG.ship.gameOverTime : Game.GHOST);
      this.radio.say('Hull breach.', 'hull');
    }
    this.music?.duck(0.7, 1);
    if (this.hull > 0) this.audio.hurt(true);
    else this.audio.shipLost(this.lives <= 1);
    if (this.hull > 0) {
      // Hull hit: red edge flash, hit-stop, hard shake, sparks and hull shards off the ship.
      this.hud.hit('#ff2040', 0.85, true);
      this.hud.flash('#ff1030', 0.3, 0.6); // lighter than the life-lost flash, which overrides it
      this.slowmo = Math.max(this.slowmo, 0.16);
      this.addShake(1.1);
      this.bloomBoost = Math.max(this.bloomBoost, 0.35);
      this.hitTint = 1;
      this.blasts.flash(this.pos, COL.hurt, 9, 0.25);
      this.blasts.shell(this.pos, COL.hurt, 5, 0.35);
      this.blasts.debris(this.pos, this.up, this.shipHue, 7, 14, 0.35);
      this.particles.burst(this.pos, COL.hurt, 70, 16, 0.7);
      this.particles.burst(this.pos, this.shipHue, 30, 10, 0.5);
    }
    if (this.hull <= 0) {
      // Destroyed: the ship goes up like a structure, then resets.
      this.hud.hit('#ffffff', 1, true);
      this.slowmo = 0.8;
      this.addShake(2.2);
      this.bloomBoost = 0.7;
      this.hitTint = 1;
      this.blasts.flash(this.pos, 0xffffff, 18, 0.5);
      this.blasts.flash(this.pos, COL.hurt, 22, 1, 0.06);
      this.blasts.shell(this.pos, this.shipHue, 10, 0.7);
      this.blasts.shell(this.pos, COL.hurt, 18, 1.1, 0.1);
      this.blasts.debris(this.pos, this.up, this.shipHue, 18, 22, 0.5);
      this.particles.burst(this.pos, COL.hurt, 200, 26, 1.4);
      this.particles.burst(this.pos, this.shipHue, 120, 18, 1.2);
      this.lives -= 1;
      this.field.waves.shipLost();
      this.hud.flash('#ff1030', 0.85, 1.4);
      const spilt = this.loadout.shipLost(CFG.power.shipSpill);
      if (this.lives > 0) {
        this.spill(spilt);
        // Lose a ship: carry on from here with a fresh hull, a stripped loadout and a moment's cover.
        this.hull = CFG.ship.hull;
        this.invuln = CFG.ship.respawnInvuln;
        this.hud.ships(this.lives, CFG.ship.lives, 2.2, this.lives);
        this.state = { kind: 'shipLost', left: Game.GHOST, len: Game.GHOST };
        this.slowmo = 0;
      } else {
        this.hull = 0;
        this.charge = 0;
        this.tfx.hideCharge();
        const len = CFG.ship.gameOverTime;
        this.state = { kind: 'gameOver', left: len, len, t: 0, at: performance.now(), prompted: false };
        this.slowmo = 0;
        this.headline('Game over', WHITE_TEXT, 2, Game.HOLD);
        this.radio.say('Game over.');
      }
    }
  }

  /** Build a fresh world (bodies, structures, routes) and return the start body. */
  private loadWorld() {
    for (const b of this.bodies) this.scene.remove(b.group);
    const world = createWorld();
    this.bodies = world.bodies;
    for (const b of this.bodies) this.scene.add(b.group);
    this.startU = world.startU;
    world.start.visited = true;
    this.fight = world.fight;
    this.fight.glow.material.map = this.glowTex;
    this.fight.core.visited = true;
    for (const b of this.bodies) if (b.inverted && !b.interior) this.buildCore(b);
    for (const b of this.bodies) b.applyDim(); // structures are in the groups now
    this.satellites.build(this.bodies);
    this.routes.build(this.bodies);
    this.sysWorlds = [];
    return world.start;
  }
  private startU = new THREE.Vector3(0, 1, 0);

  /** Something dim turns slowly at the heart of a hollow, far overhead. */
  private buildCore(b: Body) {
    const core = new THREE.Group();
    core.add(wire(new THREE.IcosahedronGeometry(9, 1), b.color, 0.05));
    core.add(wire(new THREE.IcosahedronGeometry(5, 0), 0xffffff, 0.1));
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: b.color, opacity: 0.5, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    glow.scale.setScalar(70);
    core.add(glow);
    b.group.add(core);
    b.userData.core = core;
  }

  private placeAtStart() {
    this.u.copy(this.startU);
    tangentToward(this.u, new THREE.Vector3(0, 0, -1), this.f);
    this.alt = (this.current.altMin + this.current.altMax) / 2;
    this.vAlt = 0;
    this.speed = CFG.ship.speed;
    this.current.worldPos(this.u, this.alt, this.pos);
  }

  /** Drop the fight inside Kettle where it stands, with whatever was about to happen in it. */
  private stopFight() {
    this.beats = [];
    this.phase = 'off';
    this.strikes.clear();
    this.lattice?.dispose();
    this.lattice = null;
  }

  /** Out of lives: everything back to how a new game starts. */
  private reset() {
    this.musicReset = true;
    this.state = { kind: 'playing' };
    this.masterWave = false;
    if (this.paused) this.togglePause();
    this.stopFight();
    this.clearTrail();
    this.shouts.clear();
    if (this.transit) {
      this.disposeTransit(this.transit);
      this.transit = null;
    }
    this.tfx.hideCharge();
    this.tfx.hideCapture();
    this.clearField();
    this.blasts.clear();

    this.current = this.loadWorld();
    this.shownKey = '';
    this.placeAtStart();
    document.getElementById('hud')!.classList.remove('paused');
    this.hull = CFG.ship.hull;
    this.lives = CFG.ship.lives;
    this.score = 0;
    this.bombs = CFG.bomb.start;
    this.charge = 0;
    this.loadout.reset();
    this.invuln = 0;
    this.lastWin = 'none';
    this.stranded = 0;
    // Juice, cooldowns and the ship's look start fresh too; the autopilot forgets its old route.
    this.shake = this.rumble = this.slowmo = this.hitTint = this.bloomBoost = 0;
    this.fireCd = this.bombCd = this.seekCd = 0;
    this.roll = 0;
    this.shipCond = 1;
    this.autopilot = new Autopilot();

    this.enterWorld(this.current);
    this.headline(this.current.name, this.current.color);
    this.radio.say(this.current.name);
  }

  // ---------------------------------------------------------------- powerups

  /**
   * A kill's drop: the weapon an enemy carried (rolled at its spawn), or a repair in its place if you're
   * hurt; turrets and flak sometimes a repair.
   */
  /** Waves: a squadron that holds station in front of you until it's wiped out. */
  private onWave(ev: 'warn' | 'start' | 'clear', n: number, at: THREE.Vector3, color: number, fast: boolean) {
    if (this.mode !== 'surface') return;
    // Waves arrive unannounced: they're seen coming over the horizon, and that's the warning.
    if (ev !== 'clear') return;
    this.motif?.clear();
    // Just caught a spilt weapon: no new one yet, however quick (so it isn't called fast), but a repair still can.
    const dry = this.loadout.dry > 0;
    const bonus = 500 * n;
    this.score += bonus;
    const css = `#${new THREE.Color(color).getHexString()}`;
    this.hud.callout(fast && !dry ? `FAST +${bonus}` : `+${bonus}`, at, { color: css });
    this.hud.flash(css, 0.25, 0.8);
    this.bloomBoost = Math.max(this.bloomBoost, 0.4);
    const b = this.current;
    b.locate(at, tmp);
    this.blasts.ring(b.worldPos(tmp, 0.2, new THREE.Vector3()), tmp, color, 30, 0.9);
    // A clear pays out: a weapon you're short of, or a patch-up if you're hurt (or have them all full).
    // Only a quick clear does, unless you're out of bombs with nowhere else to get them: then every one pays those.
    const B = CFG.bomb;
    if (this.bombStarved()) {
      this.pickups.spawn(b, at, 'bomb', true, fast ? B.perWave : B.waveSlow);
      return;
    }
    if (!fast) return;
    const hurt = this.hull < CFG.ship.hull;
    const mod = this.loadout.pick();
    let kind: PickupKind | null = hurt && (Math.random() < 0.35 || !mod) ? 'hull' : dry ? null : mod;
    if (kind !== 'hull' && this.bombs < B.max && (this.bombsShort() > 0 ? !kind || Math.random() < B.waveChance : !mod && this.bodies.some((o) => this.needsBombs(o)))) kind = 'bomb';
    if (!kind) return;
    this.pickups.spawn(b, at, kind, false, kind === 'bomb' ? B.perWave : undefined);
  }

  /** Throw a level of each of these weapons out ahead, to alternate sides (surface only: a warp has nowhere for them to go). */
  private spill(mods: Mod[]) {
    if (this.mode !== 'surface') return;
    const [a0, a1] = CFG.power.spill.angle;
    let side = Math.random() < 0.5 ? -1 : 1;
    for (const m of mods) {
      this.pickups.spill(this.current, this.u, this.f, this.alt, m, side * THREE.MathUtils.lerp(a0, a1, Math.random()));
      side = -side;
    }
  }

  private drop(kind: string, at: THREE.Vector3, carry: PickupKind | null = null) {
    if (this.mode !== 'surface') return;
    const b = this.current;
    const P = CFG.power;
    const hurt = this.hull < CFG.ship.hull;
    if (kind === 'cache') {
      // Caches hold any weapon; a patch-up now and then if you're hurt.
      const mod = this.loadout.pick();
      const kind = hurt && (Math.random() < 0.25 || !mod) ? 'hull' : mod;
      if (kind) this.pickups.spawn(b, at, kind);
      return;
    }
    // A carrier drops what it was showing (a repair or its weapon: see the enemy's badge).
    if (carry) this.pickups.spawn(b, at, carry);
    else if (hurt && Math.random() < (P.repair[kind] ?? 0)) this.pickups.spawn(b, at, 'hull');
  }

  private collect(kind: PickupKind, amount?: number, spilt = false) {
    this.audio.pickup(kind);
    if (kind === 'bomb') {
      const n = amount ?? Math.max(1, this.supplyAmount);
      const before = this.bombs;
      this.bombs = Math.min(CFG.bomb.max, this.bombs + n);
      this.bombsGained(this.bombs - before);
      return;
    }
    if (kind === 'hull') {
      // Stealth tracks hull health: repairs restore it, up to the limit.
      const before = this.hull;
      this.hull = Math.min(CFG.ship.hull, this.hull + 1);
      this.shout(this.hull > before ? 'HULL REPAIRED' : 'HULL FULL');
      if (this.hull > before) this.radio.say('Hull repaired.', 'hull');
      return;
    }
    if (!(spilt ? this.loadout.rescue(kind) : this.loadout.add(kind))) return; // already full
    this.announce(`${MOD_NAME[kind]} plus one.`);
  }

  /** "Bombs plus two." over the radio, BOMBS +2 on screen. */
  private bombsGained(n: number) {
    if (n <= 0) return;
    this.announce(`Bombs plus ${NUMBER[n] ?? n}.`);
  }

  /** One line, said and shown: "Spread plus one." over the radio is SPREAD +1 up over the sky. */
  private announce(line: string) {
    // On screen, counts are figures: "Spread plus one." is said, SPREAD +1 is shown.
    const text = line.replace(/\.$/, '').replace(/ plus (\w+)/i, (_, w: string) => {
      const n = NUMBER.indexOf(w.toLowerCase());
      return ` +${n >= 0 ? n : w}`;
    });
    this.shout(text);
    this.radio.say(line);
  }

  /** A big beat (a world reached, a route opened): its name in large letters over the sky. */
  private headline(title: string, color?: THREE.Color, size = 1.5, life = 2.6) {
    const c = color ?? this.bound.color;
    this.shouts.show(title, c, size, life);
  }

  /** News about you: wireframe letters up over the sky, in the colour of the world you're on. */
  private shout(text: string, life?: number) {
    this.shouts.show(text, this.bound.color, 1, life);
  }

  /** Every shot carries the build's blast and pierce, the ship's and the pods' alike. */
  private mods(): ShotMods {
    const L = this.loadout;
    const blast = L.level('blast');
    return {
      pierce: L.level('pierce'),
      hits: new Set(),
      blast: blast ? CFG.power.blastBase + CFG.power.blastPerLevel * blast : 0,
      seek: 0,
    };
  }

  /**
   * A shot, showing what it carries: blast makes it fatter and orange, pierce longer and hotter yellow
   * (both: longer, fatter, amber), each more so with level.
   */
  private shotMesh(missile: boolean) {
    const L = this.loadout;
    const blast = L.level('blast'), pierce = L.level('pierce');
    const color = blast && pierce ? 0xffc040 : blast ? 0xffa030 : pierce ? 0xffff40 : undefined;
    const m = missile ? missileMesh() : bulletMesh(color);
    const w = 1 + 0.35 * blast;
    m.scale.set(w, w, (1 + 0.45 * pierce) * (1 + 0.1 * blast));
    return m;
  }

  /**
   * One volley's worth of fire: the ship's own twin shot, then each pod's weapon from where the pod
   * is (spread: an angled pair, wider for each spread pod; seek: missiles), all along the way you're
   * facing. `shot(from, side, yaw, missile)`: `from` null is the ship.
   */
  private volley(shot: (from: Pod | null, side: number, yaw: number, missile: boolean) => void, spreadScale: number) {
    const S = CFG.ship;
    const P = CFG.power;
    if (this.fireCd <= 0) {
      this.fireCd = S.fireInterval;
      shot(null, -1, 0, false);
      shot(null, 1, 0, false);
      // Each spread pod fires a pair ±h about its own heading. The headings fan out symmetrically by
      // slot (left to right): one pod points dead ahead; two point out by h, so each inner shot runs
      // parallel to the main gun; three fan the sides out to 2h to make room for the centre pair.
      const spread = this.pods.filter((p) => p.kind === 'spread');
      const h = P.spreadAngle * spreadScale;
      spread.forEach((pod, i) => {
        const s = i - (spread.length - 1) / 2; // slot, negative = left
        const aim = -2 * s * h; // positive yaw turns left
        shot(pod, 0, aim + h, false);
        shot(pod, 0, aim - h, false);
      });
    }
    for (const pod of this.pods) {
      if (pod.kind !== 'seek' || pod.cd > 0) continue;
      pod.cd = P.seekInterval;
      shot(pod, 0, 0, true);
    }
  }

  private fireSurface(b: Body) {
    const S = CFG.ship;
    const P = CFG.power;
    this.volley((pod, side, yaw, missile) => {
      const bu = new THREE.Vector3();
      const bf = new THREE.Vector3();
      let alt = this.alt;
      if (pod) {
        // From the pod, heading the way the ship faces (carried over to where the pod is).
        alt = THREE.MathUtils.clamp(b.locate(pod.pos, bu), b.altMin, b.altMax);
        bf.copy(this.f).addScaledVector(bu, -this.f.dot(bu)).normalize();
      } else {
        bu.copy(this.u);
        bf.copy(this.f);
        // sidestep the muzzle by rotating around f (positive side = right)
        bu.applyQuaternion(new THREE.Quaternion().setFromAxisAngle(bf, (side * 0.7) / b.orbit(alt)));
        orthonormalize(bu, bf);
      }
      // On an inside world u points away from your up, so a turn about it goes the other way.
      if (yaw) turn(bu, bf, b.inverted ? -yaw : yaw);
      const mods = this.mods();
      if (missile) mods.seek = P.seekTurn;
      this.addBullet({
        kind: 'surface', body: b, u: bu, f: bf, alt,
        speed: (missile ? P.seekSpeed : S.bulletSpeed) + this.speed,
        life: missile ? P.seekLife : S.bulletLife, mesh: this.shotMesh(missile), ...mods,
      });
    }, 1);
  }

  private fireTransit(tan: THREE.Vector3, up: THREE.Vector3, right: THREE.Vector3, railSpeed: number) {
    const S = CFG.ship;
    const P = CFG.power;
    this.volley((pod, side, yaw, missile) => {
      const p = pod ? pod.pos.clone() : this.pos.clone().addScaledVector(right, side * 0.7);
      const v = tan.clone().applyAxisAngle(up, yaw).multiplyScalar(railSpeed + (missile ? P.seekSpeed : S.bulletSpeed));
      const mods = this.mods();
      if (missile) mods.seek = P.seekTurn;
      const tr = this.transit;
      let tube: FreeBullet['tube'];
      if (tr?.slide && tr.wall) {
        // Pods sit a little off the ship: carry that offset as angle and height round the tube.
        const w = tr.wall, R = Math.max(4, tr.slide.radius - w.h);
        const off = tmp2.copy(p).sub(this.pos);
        const sp = v.length();
        tube = { d: tr.dist + 1, th: w.th + off.dot(right) / R, h: THREE.MathUtils.clamp(w.h + off.dot(up), 0.3, CFG.transfer.slideHMax + 2),
          vd: sp * Math.cos(yaw), vth: -sp * Math.sin(yaw) };
      }
      this.addBullet({ kind: 'free', pos: p, vel: v, life: (missile ? P.seekLife : S.bulletLife) * 1.5, mesh: this.shotMesh(missile), tube, ...mods });
    }, 0.5);
  }

  /** Nearest thing worth homing on from p, roughly ahead of dir. Written into `out`. */
  private seekTarget(p: THREE.Vector3, dir: THREE.Vector3, out: THREE.Vector3): boolean {
    const R = CFG.power.seekRange;
    let best = R * R;
    let found = false;
    const consider = (t: THREE.Vector3) => {
      tmp.copy(t).sub(p);
      const d2 = tmp.lengthSq();
      if (d2 < best && tmp.dot(dir) > -0.2 * Math.sqrt(d2)) { best = d2; out.copy(t); found = true; }
    };
    if (this.mode === 'surface') {
      const b = this.current;
      // The boss's weak points are open only briefly: while one is, missiles go for it over anything else.
      if (this.lattice && b === this.fight?.core) {
        for (const at of this.lattice.openPoints()) consider(at);
        if (found) return true;
      }
      for (const e of this.field.enemies) consider(e.pos);
      for (const s of b.structures) {
        if (s.alive && (s.kind === 'turret' || s.kind === 'depot' || s.kind === 'flak' || s.kind === 'cache' || s.kind === 'anchor')) consider(b.worldPos(s.u, s.height * 0.5, tmp3));
      }
    } else if (this.transit) {
      for (const r of this.transit.rocks) consider(r.pos);
      for (const t of this.transit.haz?.targets() ?? []) consider(t);
    }
    return found;
  }

  private splash(body: Body | null, p: THREE.Vector3, r: number, skip = 0) {
    if (r <= 0) return;
    this.particles.burst(p, COL.blast, 18, r * 5, 0.3);
    if (body) {
      this.field.splash(p, r, skip);
      this.structs.splash(body, p, r);
      if (this.lattice && body === this.fight?.core) this.lattice.splash(p, r, 1);
    } else if (this.transit) {
      const pts = this.transit.haz?.splash(p, r) ?? 0;
      if (pts) { this.score += pts; this.hud.callout(`+${pts}`, p, { small: true }); this.audio.kill(0.5, 0, this.at(p, 1.3)); }
      const rocks = this.transit.rocks;
      for (let j = rocks.length - 1; j >= 0; j--) {
        if (rocks[j].pos.distanceTo(p) < r + rocks[j].radius) { this.score += 50; this.hud.callout('+50', rocks[j].pos, { small: true }); this.destroyRock(j); }
      }
    }
  }

  // ---------------------------------------------------------------- view

  private updateShadow() {
    const sh = this.shadow;
    const tr = this.transit;
    const slide = tr?.slide && tr.wall ? tr : null;
    sh.visible = (this.mode === 'surface' || slide !== null) && this.alive;
    if (!sh.visible) return;
    // Lit from a little behind: the shadow leads you slightly. Straight down, it'd drop off the bottom of the
    // chase view high in the band; with this lead it slides from under the ship to a ship-length below it.
    let h: number;
    if (slide) {
      // In the slide: on the tube wall under you, at your angle round it.
      const T = CFG.transfer, w = slide.wall!, sl = slide.slide!;
      h = THREE.MathUtils.clamp((w.h - T.slideHMin) / (T.slideHMax - T.slideHMin), 0, 1);
      const d = slide.dist + (w.h - T.slideHMin) * Game.SHADOW_LEAD;
      wallPoint(sl, d, w.th, 0.12, sh.position);
      tmp3.copy(pointOn(sl, d, tmp3)).sub(sh.position).normalize();
      orient(sh, tmp3, this.fwd);
    } else {
      const b = this.current;
      h = THREE.MathUtils.clamp((this.alt - b.altMin) / Math.max(1, b.altMax - b.altMin), 0, 1);
      tmp3.copy(this.u).multiplyScalar(b.radius).addScaledVector(this.fwd, (this.alt - b.altMin) * Game.SHADOW_LEAD).normalize();
      b.worldPos(tmp3, 0.12, sh.position);
      orient(sh, this.up, this.fwd);
    }
    sh.scale.setScalar(1 + h * 0.7);
    const a = 0.6 * (1 - 0.65 * h);
    for (const c of sh.children) ((c as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = Math.min(1, a * c.userData.o);
  }

  private updateShipVisual(dt: number) {
    if (this.mode === 'surface') {
      this.roll += (-this.ctl.steer * CFG.ship.rollMax - this.roll) * damp(6, dt);
    }
    this.shipMesh.position.copy(this.pos);
    orient(this.shipMesh, this.up, this.fwd);
    this.shipMesh.rotateZ(this.roll);
    this.shipMesh.rotateX(this.mode === 'surface' ? this.vAlt * 0.03 : this.transit!.vy * 0.012);
    this.shipMesh.visible = !this.over && (this.invuln <= 0 || Math.floor(this.invuln * 16) % 2 === 0);
    this.updateShadow();
    // Condition: a healthy hull is nearly see-through (stealthy); damage fills it in with the planet's colour.
    // Eased, so a hit reads as the cloak failing rather than snapping.
    // Ease toward the local colour, lifted toward white so the ship still stands out on its world.
    const where = this.bound;
    this.shipHue.lerp(tmpC.copy(where.color).lerp(WHITE_C, 0.15), damp(1.2, dt));
    this.updateChromeColor();
    const cond = THREE.MathUtils.clamp(this.hull / CFG.ship.hull, 0, 1);
    this.shipCond += (cond - this.shipCond) * damp(3, dt);
    const c = this.shipCond;
    const damage = 1 - c; // 0 → 0.33 → 0.67
    this.shipEdge.color.copy(this.shipHue);
    this.hitTint = Math.max(0, this.hitTint - dt * 1.8);
    this.shipEdge.color.lerp(COL.hurt, this.hitTint);
    // Last hull point: the ship itself pulses red.
    const crit = this.hull === 1 ? 0.5 + 0.5 * Math.sin(performance.now() * 0.009) : 0;
    this.shipEdge.color.lerp(COL.hurt, 0.7 * crit);
    // Full stealth glows: hot edges (over 1, so the bloom catches them) and a halo, both fading with damage.
    const cloak = c * c * (1 - this.hitTint);
    this.shipEdge.color.multiplyScalar(1 + 0.8 * cloak);
    this.shipEdge.opacity = Math.min(1, 0.75 + 0.25 * damage + this.hitTint);
    this.shipHalo.material.color.copy(this.shipHue);
    this.shipHalo.material.opacity = 0.14 * cloak;
    const solid = Math.min(1, damage * 1.2 + this.hitTint * 0.5);
    this.shipFill.color.copy(this.shipEdge.color).multiplyScalar(0.22);
    this.shipFill.opacity = 0.06 + 0.84 * solid;

    this.updatePods(dt);

    // engine trail
    tmp2.copy(this.fwd).multiplyScalar(-1.2).add(this.pos);
    if (Math.random() < 0.5) this.particles.emit(tmp2, this.fwd.clone().multiplyScalar(-4), this.shipHue.clone().multiplyScalar(0.25), 0.12, 1);
  }

  /**
   * Pods: every level you carry flies with you as a small copy of its pickup, on a ring round the
   * ship (spread in front, seek behind, pierce above and blast below), easing after its slot so it swings a little through turns. New ones
   * fly out from the ship; one lost breaks up where it is.
   */
  private updatePods(dt: number) {
    // Every level flies as a pod. Spread and seek pods are guns; blast and pierce pods just ride along
    // (their effect is on every shot), so the build always reads at a glance.
    const stack = this.loadout.stack;
    if (stack.length !== this.pods.length || stack.some((m, i) => this.pods[i].kind !== m)) {
      // Keep the pods that are still carried (in order), make new ones, break the rest.
      const old = [...this.pods];
      this.pods = stack.map((m) => {
        const i = old.findIndex((p) => p.kind === m);
        if (i >= 0) return old.splice(i, 1)[0];
        // Outline only, a touch dimmer than the pickup: the build reads without crowding the ship.
        const mesh = pickupToken(m, 0);
        mesh.children[0].visible = false;
        ((mesh.children[1] as THREE.LineSegments).material as THREE.LineBasicMaterial).color.multiplyScalar(POD.bright);
        mesh.scale.setScalar(POD.size);
        this.scene.add(mesh);
        return { kind: m, mesh, pos: this.pos.clone(), off: new THREE.Vector3(), cd: Math.random() * CFG.power.seekInterval, age: Math.random() * 5 };
      });
      for (const p of old) {
        this.particles.burst(p.pos, new THREE.Color(PICKUP_INFO[p.kind].color), 30, 8, 0.5);
        this.scene.remove(p.mesh);
        disposeWire(p.mesh);
      }
    }
    const right = tmp3.crossVectors(this.fwd, this.up).normalize();
    const k = damp(POD.follow, dt);
    // Spread across the front and seek across the back, round the ship; pierce over it and blast
    // under it, each opening out in a V as levels stack (bearings there are round the nose: 0 straight up).
    const place: Record<Mod, [number, number, number]> = {
      spread: [0, POD.frontArc, POD.front], seek: [180, POD.backArc, POD.back],
      pierce: [0, POD.vArc, POD.v], blast: [180, POD.vArc, POD.v],
    };
    const slot = (kind: Mod) => podBearings(this.pods.filter((q) => q.kind === kind).length, place[kind][0], place[kind][1]);
    const bearings = { spread: slot('spread'), seek: slot('seek'), blast: slot('blast'), pierce: slot('pierce') } as Record<Mod, number[]>;
    const used = { spread: 0, seek: 0, blast: 0, pierce: 0 } as Record<Mod, number>;
    this.pods.forEach((p) => {
      const a = THREE.MathUtils.degToRad(bearings[p.kind][used[p.kind]++]);
      const r = place[p.kind][2];
      // The slot, relative to the ship; the pod's offset eases after it (so it swings out through a
      // turn, and slides round when the formation changes), riding along with the ship at any speed.
      if (p.kind === 'pierce' || p.kind === 'blast') tmp.copy(this.fwd).multiplyScalar(-POD.vBack).addScaledVector(this.up, Math.cos(a) * r).addScaledVector(right, Math.sin(a) * r);
      else tmp.set(0, 0, 0).addScaledVector(this.fwd, Math.cos(a) * r).addScaledVector(right, Math.sin(a) * r);
      p.off.lerp(tmp, k);
      p.pos.copy(this.pos).add(p.off);
      p.mesh.position.copy(p.pos);
      p.mesh.visible = this.shipMesh.visible;
      p.age += dt;
      poseToken(p.mesh, p.age, this.up);
      p.cd -= dt;
    });
  }

  private updateCamera(dt: number) {
    const C = CFG.camera;
    // Blend between surface and transit rigs so mode changes glide rather than cut.
    this.camBlend += ((this.mode === 'transit' ? 1 : 0) - this.camBlend) * damp(2.5, dt);
    const lerp = THREE.MathUtils.lerp;
    const S = C.surface, T = C.transit, w = this.camBlend;
    const back = lerp(S.back, T.back, w), up = lerp(S.up, T.up, w);
    // Surface aim from the actual vertical view, so landscape screens (narrower) don't push the ship off the bottom.
    const halfV = THREE.MathUtils.degToRad(portraitFov(C.fov, this.camera.aspect)) / 2;
    const aimDown = Math.max(0.05, Math.atan2(S.up + S.lookDown, S.back) - S.shipFrame * halfV);
    const surfLook = (S.up + S.lookDown) / Math.tan(aimDown) - S.back;
    const lookAhead = lerp(surfLook, T.lookAhead, w), lookDown = lerp(S.lookDown, T.lookDown, w);
    // Top-down: only on a surface (transits keep the chase cam), eased in and out.
    this.topBlend += ((this.topDown && this.flying ? 1 : 0) - this.topBlend) * damp(3, dt);
    const tb = THREE.MathUtils.smootherstep(this.topBlend, 0, 1);
    const Tp = C.top;
    const desired = tmp.copy(this.fwd).multiplyScalar(-lerp(back, Tp.back, tb)).addScaledVector(this.up, lerp(up, Tp.up, tb));
    const k = damp(this.mode === 'transit' ? C.lerp * 1.6 : C.lerp, dt);
    // Smooth the offset in a ship-relative way so speed never causes lag.
    this.camOffset.lerp(desired, k);
    this.camUp.lerp(this.up, k).normalize();
    this.camera.position.copy(this.pos).add(this.camOffset);
    if (this.shake > 0.01) {
      const a = this.shake * 0.6;
      this.camera.position.x += (Math.random() * 2 - 1) * a;
      this.camera.position.y += (Math.random() * 2 - 1) * a;
      this.camera.position.z += (Math.random() * 2 - 1) * a;
    }
    this.camera.up.copy(this.camUp);
    // Shudder: layered low-frequency sines so it rolls and sways rather than buzzes.
    const r = this.rumble;
    const b = this.current;
    if (r > 0.005) {
      const t = this.rumbleT;
      const right = tmp3.crossVectors(this.fwd, this.camUp).normalize();
      const sx = Math.sin(t * 31) + 0.5 * Math.sin(t * 53 + 1.3);
      const sy = Math.sin(t * 37 + 0.7) + 0.5 * Math.sin(t * 61 + 2.1);
      this.camera.position.addScaledVector(right, sx * r * 0.35).addScaledVector(this.camUp, sy * r * 0.3);
      this.camera.up.applyAxisAngle(this.fwd, Math.sin(t * 23) * r * 0.035);
      // The ground trembles too (visual only: the body's group, not its centre).
      b.group.position.copy(b.center).addScaledVector(right, Math.sin(t * 43) * r * 0.25).addScaledVector(this.camUp, Math.sin(t * 47 + 1) * r * 0.2);
    } else if (!b.group.position.equals(b.center)) {
      b.group.position.copy(b.center);
    }
    const look = tmp2.copy(this.pos).addScaledVector(this.fwd, lerp(lookAhead, Tp.lookAhead, tb)).addScaledVector(this.camUp, -lookDown * (1 - tb));
    // On the core, the view lifts a little toward the Lattice while it's ahead of you, so it stays in frame.
    this.bossLift += (this.bossAhead() - this.bossLift) * damp(2, dt);
    look.addScaledVector(this.camUp, this.bossLift * Game.BOSS_LIFT * (1 - tb));
    // Looking down, the screen's up is the way you're heading.
    if (tb > 0.001) this.camera.up.lerp(this.fwd, tb).normalize();
    this.tubeLean(look);
    this.outOfBody(look);
    const sw = this.sysWeight();
    this.systemView(look, sw);
    this.camera.lookAt(look);

    this.fovKick *= Math.exp(-3 * dt);
    const fov = portraitFov(lerp(this.mode === 'transit' ? C.transitFov : C.fov + this.charge * 9 + this.bossLift * 6, Tp.fov, tb) + this.fovKick, this.camera.aspect);
    if (this.fovBase < 0) this.fovBase = this.camera.fov;
    this.fovBase += (fov - this.fovBase) * damp(3, dt);
    this.camera.fov = lerp(this.fovBase, Game.SYS_FOV, sw);
    this.camera.updateProjectionMatrix();
  }

  private bossLift = 0;
  private static readonly BOSS_LIFT = 2.2;
  /** 0..1: how much the Lattice is in front of you and close enough to frame. */
  private bossAhead() {
    const L = this.lattice;
    if (!L || L.stage >= 3 || this.mode !== 'surface' || this.current !== this.fight?.core) return 0;
    const d = tmp3.copy(L.pos).sub(this.pos);
    const dist = d.length();
    const ahead = d.dot(this.fwd) / (dist || 1);
    return THREE.MathUtils.smoothstep(ahead, 0.2, 0.7) * (1 - THREE.MathUtils.smoothstep(dist, 90, 150));
  }

  /**
   * On the slide, the follow camera lags your sweep round the tube: steering swings it the other way,
   * so the ship slides off centre toward where it's going and the motion reads.
   */
  private tubeLean(look: THREE.Vector3) {
    const w = this.transit?.wall;
    if (!w || !this.transit?.slide) return;
    const k = THREE.MathUtils.smoothstep(radiusAt(this.transit.slide, this.transit.dist), 6, 22);
    const right = tmp.crossVectors(this.fwd, this.up).normalize();
    const s = -(w.vth / CFG.transfer.slideWallSpeed) * Game.TUBE_LEAN * k;
    this.camera.position.addScaledVector(right, s);
    look.addScaledVector(right, s * 0.6);
  }
  private static readonly TUBE_LEAN = 1.5;

  /**
   * Blend the camera (already posed) out to the system view: high above the middle of the worlds, looking
   * down, with the way you're heading (or where you're warping to) up the screen. The pull-back
   * runs in distance, not straight-line, so it zooms out at an even rate rather than leaping off. The ship
   * and the satellites grow as it does, so they still read from up there.
   */
  private systemView(look: THREE.Vector3, w: number) {
    let e = 0;
    if (w > 0) {
      if (!this.sysWorlds.length) {
        this.sysWorlds = this.bodies.filter((b) => !this.bodies.some((o) => o !== b && o.radius > b.radius && o.center.distanceTo(b.center) + b.radius <= o.radius + 1));
      }
      const N = sysN.set(0, 1, 0);
      // Centred on the box round the worlds (seen from above), so it frames evenly.
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y = 0;
      for (const b of this.sysWorlds) {
        x0 = Math.min(x0, b.center.x - b.radius); x1 = Math.max(x1, b.center.x + b.radius);
        z0 = Math.min(z0, b.center.z - b.radius); z1 = Math.max(z1, b.center.z + b.radius);
        y += b.center.y / this.sysWorlds.length;
      }
      const c = sysC.set((x0 + x1) / 2, y, (z0 + z1) / 2);
      let ext = 0, top = -Infinity;
      for (const b of this.sysWorlds) {
        ext = Math.max(ext, Math.hypot(b.center.x - c.x, b.center.z - c.z) + b.radius);
        top = Math.max(top, b.center.y + b.radius);
      }
      const halfV = THREE.MathUtils.degToRad(Game.SYS_FOV / 2);
      const half = Math.min(halfV, Math.atan(Math.tan(halfV) * this.camera.aspect));
      const H = (ext * 1.14) / Math.tan(half);
      const at = sysAt.copy(c).addScaledVector(N, H + (top - c.y));
      // A slow drift while you hang there: the camera sways a little off centre (still looking at the
      // middle, so the worlds shift against each other) and the view turns very slowly.
      const t = this.state.kind === 'gameOver' ? this.state.t : this.pauseT;
      at.x += Math.sin(t * 0.21) * ext * 0.07;
      at.z += Math.sin(t * 0.17 + 1.2) * ext * 0.07;
      // Up the screen: the way to the world you're warping to, or the way you're flying.
      const tr = this.transit;
      const head = tr && tr.kind === 'warp' ? sysHead.subVectors(tr.target.center, tr.from.center) : sysHead.copy(this.fwd);
      head.addScaledVector(N, -head.dot(N));
      if (head.lengthSq() < 1e-6) head.set(0, 0, -1);
      head.normalize().applyAxisAngle(N, t * 0.04);
      // Even-rate zoom: the distance grows geometrically with the weight.
      const d0 = Math.max(1, this.camera.position.distanceTo(look));
      const r = Math.max(1.001, this.camera.position.distanceTo(at) / d0);
      e = (Math.pow(r, w) - 1) / (r - 1);
      this.camera.position.lerp(at, e);
      look.lerp(c, e);
      this.camera.up.lerp(head, w).normalize();
    }
    // On a tall (portrait) screen the view has to stand much further back to fit the worlds across its
    // width: reach the far plane out to the furthest of them, and back to normal once in close again.
    let far = Game.FAR;
    if (w > 0) for (const b of this.sysWorlds) far = Math.max(far, this.camera.position.distanceTo(b.center) + b.radius * 2);
    if (far !== this.camera.far) {
      this.camera.far = far;
      this.camera.updateProjectionMatrix();
    }
    this.shipMesh.scale.setScalar(1 + e * 24);
    this.satellites.magnify(1 + e * 4);
    this.routes.view(w);
    // Paused in a tunnel: all of it lights up, so you can see where it goes.
    const rk = THREE.MathUtils.smoothstep(w, 0.2, 0.8);
    if (this.transit) for (const t of this.transit.tunnels) t.reveal(rk);
    for (const t of this.trail) { t.reveal(rk); t.group.visible = rk > 0.01; }
    this.sysNames(THREE.MathUtils.smoothstep(w, 0.6, 1));
  }

  /** Each world's name over it in the system view, fading in once the camera is most of the way out. */
  private sysLabels = new Map<Body, HTMLDivElement>();
  private sysLit: Body | null = null;
  private sysNames(k: number) {
    if (k <= 0.001) {
      if (this.sysLit) { this.sysLit.glowCeiling(0); this.sysLit = null; }
      for (const el of this.sysLabels.values()) el.style.display = 'none';
      return;
    }
    // A new game brings new worlds: drop the old ones' labels.
    for (const [b, el] of this.sysLabels) if (!this.sysWorlds.includes(b)) { el.remove(); this.sysLabels.delete(b); }
    const host = document.getElementById('hud') ?? document.body;
    const W = innerWidth, H = innerHeight;
    // The world you're on (or the one it's nested inside) stands out; the rest are quiet.
    const cur = this.current;
    const here = this.sysWorlds.find((b) => b === cur || b.center.distanceTo(cur.center) + cur.radius <= b.radius + 1);
    // The world you're on lights its ceiling dots up into a glowing shell.
    if (this.sysLit && this.sysLit !== here) this.sysLit.glowCeiling(0);
    this.sysLit = here ?? null;
    here?.glowCeiling(k);
    for (const b of this.sysWorlds) {
      let el = this.sysLabels.get(b);
      if (!el) {
        el = document.createElement('div');
        const hex = `#${b.color.getHexString()}`;
        el.textContent = b.name;
        el.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;white-space:nowrap;letter-spacing:0.3em;text-transform:uppercase;';
        el.dataset.hex = hex;
        host.appendChild(el);
        this.sysLabels.set(b, el);
      }
      const on = b === here;
      if (el.dataset.on !== `${on}`) {
        el.dataset.on = `${on}`;
        const hex = el.dataset.hex!;
        el.style.fontSize = on ? '14px' : '11px';
        el.style.color = on ? '#fff' : hex;
        el.style.textShadow = on ? `0 0 3px #000, 0 0 8px ${hex}, 0 0 16px ${hex}` : '0 0 3px #000, 0 0 6px #000';
      }
      const v = sysAt.copy(b.center).project(this.camera);
      if (v.z > 1) { el.style.display = 'none'; continue; }
      el.style.display = '';
      el.style.opacity = `${k * (on ? 1 : 0.65)}`;
      // Centred on the world (the trailing letter-space nudged back so the word sits truly centred).
      el.style.transform = `translate(${((v.x + 1) / 2) * W}px, ${((1 - v.y) / 2) * H}px) translate(calc(-50% + 0.15em), -50%)`;
    }
  }

  /**
   * Out of body, after losing a ship: float up and back above the ship, looking straight
   * down at it, then (from a death) spring back into the chase seat with a little overshoot. Blends the
   * normal camera pose (already set) toward the floating one. The same eased weight muffles the music.
   */
  private outOfBody(look: THREE.Vector3) {
    let w = 0, t = 0, h = 10;
    const st = this.state;
    if (st.kind !== 'playing') {
      const final = st.kind !== 'shipLost'; // no return
      const G = st.len, R = Game.GHOST_RETURN;
      t = G - st.left; // real seconds since death
      const out = final ? G : G - R;
      if (t < out) {
        const k = Math.min(1, t / 0.9);
        w = 1 - (1 - k) ** 3; // ease out of the body
      } else {
        // easeOutBack: overshoots past the chase seat, then settles.
        const p = (t - out) / R, c = 1.9;
        w = 1 - (1 + (c + 1) * (p - 1) ** 3 + c * (p - 1) ** 2);
      }
      const rise = Math.min(1, t / out);
      // Keeps drifting upward while you hang there; on the final death it carries on, pulling right away.
      h = 10 + (final ? 45 : 20) * (1 - (1 - rise) ** 2);
    }
    // Paused, the music muffles the same way (the camera goes out to the system view).
    this.music?.muffle(Math.max(w, THREE.MathUtils.smoothstep(this.pauseK, 0, 1)));
    if (w === 0) return;
    const ghostPos = tmp3.copy(this.pos).addScaledVector(this.up, h).addScaledVector(this.fwd, -h * 0.25);
    this.camera.position.lerp(ghostPos, w);
    look.lerp(this.pos, Math.min(1, Math.max(0, w)));
    // Looking down, "up" on screen is the way you were flying; a slow turn sells the drift.
    const ghostUp = this.fwd.clone().applyAxisAngle(this.up, t * 0.12);
    this.camera.up.lerp(ghostUp, Math.min(1, Math.max(0, w))).normalize();
  }

  /**
   * Browser chrome follows the world you're in: theme-color for Chrome/Android, the page background for
   * Safari (which tints its tab bar from it). Dimmed so the toolbar doesn't glare; the canvas hides the page.
   */
  private chromeHex = '';
  private chromeMeta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  private updateChromeColor() {
    const hex = `#${tmpC.copy(this.shipHue).multiplyScalar(0.45).getHexString()}`;
    if (hex === this.chromeHex) return;
    this.chromeHex = hex;
    this.chromeMeta?.setAttribute('content', hex);
    document.documentElement.style.backgroundColor = hex;
    document.body.style.backgroundColor = hex;
  }

  private hudCommon() {
    return {
      realDt: this.realDt,
      lives: this.lives,
      livesMax: CFG.ship.lives,
      bombs: this.bombs,
      bombsMax: CFG.bomb.max,
      routes: this.bound.links
        .map((l) => ({ name: l.to.name, color: `#${l.to.color.getHexString()}`, open: l.open, fresh: l.open && !l.to.visited })),
      progress: this.progress(),
    };
  }

  /** The progress rows: every world with routes, in tier order (Kettle first, Crown last). */
  private progressWorlds: Body[] = [];
  private progress(): ProgressRow[] {
    if (!this.progressWorlds.length || !this.bodies.includes(this.progressWorlds[0])) {
      this.progressWorlds = this.bodies.filter((b) => b.links.length && !b.inverted).sort((a, b) => a.tier - b.tier);
    }
    // You're "on" the world you're at, or the one it's nested in (its hollow, the fight inside Kettle).
    const cur = this.current;
    const here = this.mode === 'surface' ? this.progressWorlds.find((b) => b === cur || b.center.distanceTo(cur.center) + cur.radius <= b.radius + 1) : null;
    const hex = (b: Body) => `#${b.color.getHexString()}`;
    return this.progressWorlds.map((b) => ({
      color: hex(b),
      visited: b.visited,
      here: b === here,
      keys: b.links.map((l) => ({ color: hex(l.to), open: l.open })),
      master: b.ring ? (!b.ring.master.alive ? 'down' : b.ring.armed ? 'armed' : 'sealed') : undefined,
    }));
  }

  /** How many more bombs it takes to crack the next key here (or finish the master key). */
  private bombsShort(): number {
    const b = this.current;
    if (!this.needsBombs()) return 0;
    const m = b.ring?.armed && b.ring.master.alive ? b.ring.master.hp : Infinity;
    return Math.min(m, ...b.links.map((l) => (!l.open && l.key?.alive ? l.key.hp : Infinity))) - this.bombs;
  }

  /** Short of bombs, with no depot left here and none lying about or on their way down: only a wave can pay them. */
  private bombStarved(): boolean {
    return this.bombsShort() > 0 && !this.bombSys.active
      && !this.current.structures.some((s) => s.kind === 'depot' && s.alive)
      && !this.pickups.list.some((p) => p.kind === 'bomb');
  }

  /** Something on this world still needs bombing. */
  private needsBombs(b = this.current): boolean {
    if (b.inverted) return false;
    if (b.ring?.armed && b.ring.master.alive) return true;
    return b.links.some((l) => !l.open && l.key?.alive);
  }

  private updateHud(dt: number) {
    if (this.mode === 'surface') {
      const b = this.current;
      this.hud.update(this.realDt, {
        bodyName: b.name,
        bodyInfo: '',
        alt: this.alt, altMin: b.altMin, altMax: b.altMax,
        score: this.score, hull: this.hull, hullMax: CFG.ship.hull,
        ...this.hudCommon(),
      });
    } else {
      const tr = this.transit!;
      this.hud.update(this.realDt, {
        bodyName: `${tr.kind === 'hole' ? (tr.target.inverted ? '↓' : '↑') : '→'} ${tr.target.name}`,
        bodyInfo: '',
        alt: 0, altMin: 0, altMax: 1,
        score: this.score, hull: this.hull, hullMax: CFG.ship.hull,
        ...this.hudCommon(),
      });
    }
  }
}

/**
 * Vertical FOV is fixed, so a tall phone screen sees a thin slice to the sides. Below aspect 0.85, open the
 * vertical FOV so the sides stay usable, capped short of fish-eye.
 */
function portraitFov(fov: number, aspect: number) {
  const k = Math.max(1, 0.85 / aspect);
  if (k === 1) return fov;
  const opened = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(fov) / 2) * k));
  return Math.min(108, opened);
}
