import { steer, type Audio } from './audio';

/**
 * Music: a step sequencer running a little ahead of the audio clock, and songs made of synth voices.
 * Each song is a recipe (tempo, patterns, instruments) that the game can steer: `energy` (how much is going
 * on) and `open` (a filter push, e.g. lining up a warp gate). Songs change on the bar: the old one fades out
 * as the new one comes in on a downbeat.
 */

export type TrackName = 'kettle' | 'crucible' | 'warp' | 'halo' | 'mire' | 'hollow' | 'vane' | 'crown' | 'slide' | 'core';

interface Song {
  bpm: number;
  out: GainNode;
  /** Where the song leaves for the mix, if not straight from `out` (a filter over the whole track). */
  tail?: AudioNode;
  step(n: number, t: number): void;
  stop(t: number): void;
  /** The root (MIDI) under step `n`, for anything playing along; A if it never moves. */
  root?(n: number): number;
}

/** Something that plays over whichever track is on, in its tempo (the waves' motif: see motif.ts). */
export interface Layer {
  bpm: number;
  step(n: number, t: number, root: number): void;
  /** The track's kick lands at `t`: get out of its way. */
  kicked(t: number, vol: number): void;
  /** The track changed: its bars start again. */
  realign(): void;
  /** It has the tune just now. */
  readonly leading: boolean;
}

/** Small seeded PRNG, so a pattern can be regenerated from its seed. */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

const SUB_CURVE = (() => {
  const k = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const x = (i / 255) * 2 - 1; k[i] = Math.tanh(x * 1.6); }
  return k;
})();

export class Music {
  readonly ctx: AudioContext;
  private mix: GainNode;
  private tone: BiquadFilterNode;
  private song: Song | null = null;
  private name: TrackName | null = null;
  private pending: TrackName | null = null;
  private n = 0;
  private next = 0;
  private timer = 0;
  /** The session's acid line: the slide hints at it, the Crucible plays it. */
  acidSeed = Math.floor(Math.random() * 1e9);
  /** 0..1: how much is going on. Songs add layers and open up as it rises. */
  energy = 0;
  /** 0..1: an extra filter push (the warp gate's pull). */
  open = 0;
  readonly noise: AudioBuffer;
  private layer: Layer | null = null;

  constructor(private audio: Audio) {
    const ctx = (this.ctx = audio.ctx!);
    this.mix = ctx.createGain();
    // Master tone for the music: wide open normally; closes for hits and while out of body.
    this.tone = ctx.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.frequency.value = 20000;
    this.tone.Q.value = 0.8;
    // The out-of-body filter: its own stage, driven frame by frame with the camera (see muffle()).
    this.hush = ctx.createBiquadFilter();
    this.hush.type = 'lowpass';
    this.hush.frequency.value = 20000;
    this.hush.Q.value = 0.7;
    this.mix.connect(this.tone).connect(this.hush).connect(audio.music);
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.timer = window.setInterval(() => this.tick(), 25);
  }

  /** Play `layer` over the tracks from now on. */
  over(layer: Layer) {
    this.layer = layer;
  }

  /** Plug a layer's output into the music. */
  join(out: AudioNode) {
    out.connect(this.mix);
  }

  /** Tracks report their kicks, for the layer to duck under. */
  kicked(t: number, vol: number) {
    this.layer?.kicked(t, vol);
  }

  /** Something else has the tune: tracks leave out their own. */
  get led() { return !!this.layer?.leading; }

  /** Ask for a track; it comes in on the next bar, or with `now`, at once (timed to an effect: launch, capture). */
  play(name: TrackName, now = false) {
    if (name === this.name && !this.pending) return;
    if (name === this.pending && !now) return;
    this.pending = name;
    if (!this.song || now) this.swap(this.ctx.currentTime + 0.02);
  }

  /** A fresh start (new game): quick fade on whatever's playing, and the track from its top. */
  restart(name: TrackName) {
    this.pending = name;
    this.cut = true;
    this.swap(this.ctx.currentTime + 0.02);
  }
  private cut = false;
  private warned = false;

  /** Muffle the music: `depth` 0..1, recovering over `time` seconds. */
  duck(depth: number, time: number) {
    const t = this.ctx.currentTime;
    const f = this.tone.frequency;
    f.cancelScheduledValues(t);
    f.setValueAtTime(Math.max(300, 20000 * (1 - depth) ** 3), t);
    f.setTargetAtTime(20000, t + 0.05, time / 3);
  }

  private hush: BiquadFilterNode;
  private hushK = 0;
  /**
   * Out of body (paused, or a ship lost): `k` 0..1, already eased, the same value that moves the camera.
   * The cutoff sweeps on a log scale so the sound closes as the picture pulls away; at 1 only a dull thud
   * of the low end, a touch quieter.
   */
  muffle(k: number) {
    k = Math.min(1, Math.max(0, k));
    if (k === this.hushK) return;
    this.hushK = k;
    const t = this.ctx.currentTime;
    steer(this.hush.frequency, 20000 * Math.pow(120 / 20000, k), t, 0.012);
    steer(this.hush.Q, 0.7 + 1.3 * k, t, 0.012);
    steer(this.mix.gain, 1 - 0.25 * k, t, 0.012);
  }

  private swap(t: number) {
    const name = this.pending!;
    this.pending = null;
    if (this.song) {
      const old = this.song;
      // The warp wash rings on into the arrival; everything else gets out of the way quickly.
      const wash = this.name === 'warp';
      // The wash rings on into the arrival; a track cut by a launch goes quickly, under the crack.
      old.out.gain.cancelScheduledValues(t);
      old.out.gain.setTargetAtTime(0, t, this.cut ? 0.12 : wash ? 1.5 : name === 'warp' ? 0.15 : 0.5);
      this.cut = false;
      old.stop(t + (wash ? 8 : 3));
    }
    this.name = name;
    const make: Record<TrackName, () => Song> = {
      kettle: () => new Bleep(this.ctx, this.noise, this),
      crucible: () => new Acid(this.ctx, this.noise, this),
      core: () => new Acid(this.ctx, this.noise, this, true),
      warp: () => new Drift(this.ctx, this.noise, this),
      halo: () => new Jungle(this.ctx, this.noise, this),
      mire: () => new Electro(this.ctx, this.noise, this, true),
      hollow: () => new Electro(this.ctx, this.noise, this),
      vane: () => new Goa(this.ctx, this.noise, this),
      crown: () => new Loop(this.ctx, this.noise, this),
      slide: () => new Breaks(this.ctx, this.noise, this),
    };
    this.song = make[name]();
    (this.song.tail ?? this.song.out).connect(this.mix);
    this.song.out.gain.setValueAtTime(0, t);
    // Level trims, measured so each track sits near the same loudness.
    const trim: Record<TrackName, number> = { kettle: 1.5, crucible: 0.85, core: 0.65, warp: 0.6, halo: 1.1, mire: 1.8, hollow: 2.6, vane: 1.6, crown: 1.35, slide: 1.5 };
    // Into the warp the wash swells up; out of it the beat lands with the capture's boom.
    this.song.out.gain.linearRampToValueAtTime(trim[name], t + (name === 'warp' ? 0.6 : 0.03));
    this.n = 0;
    this.next = t;
    this.layer?.realign();
  }

  /** For the #perf readout: steps that went in already late (cut short or lost), and the timer's longest wait (ms). */
  late = 0;
  timerGap = 0;
  private lastTick = 0;

  private tick() {
    const wall = performance.now();
    if (this.lastTick) this.timerGap = Math.max(this.timerGap, wall - this.lastTick);
    this.lastTick = wall;
    if (this.ctx.state !== 'running' || !this.song) return;
    // Notes go in this far ahead. The timer runs on the page's thread, so a long frame or a pause for
    // garbage collection holds it up; on a phone, especially one that has warmed up, those can run past
    // 100 ms, and a note scheduled late is cut short or lost.
    const ahead = this.ctx.currentTime + 0.3;
    if (this.next < this.ctx.currentTime - 0.5) this.next = this.ctx.currentTime + 0.02; // after a stall, don't machine-gun to catch up
    while (this.next < ahead) {
      // Changes land on the bar (into the warp wash: on the next beat, it has no bar to wait for).
      if (this.pending && this.n % (this.pending === 'warp' ? 4 : 16) === 0) this.swap(this.next);
      if (this.next < this.ctx.currentTime) this.late++;
      try {
        this.song.step(this.n, this.next);
        if (this.layer) {
          this.layer.bpm = this.song.bpm;
          this.layer.step(this.n, this.next, this.song.root?.(this.n) ?? 45);
        }
      } catch (err) {
        // A bad step must never stall the sequencer (it would replay the same step forever): skip it.
        if (!this.warned) console.error('music step', err);
        this.warned = true;
      }
      this.next += 60 / this.song.bpm / 4;
      this.n++;
    }
  }

  /** Sends for songs. */
  get verb() { return this.audio.musicVerb; }
  get echo() { return this.audio.musicEcho; }

  dispose() {
    clearInterval(this.timer);
  }
}

// ---------------------------------------------------------------- shared voices

/** A track's drum sounds: each track tunes its own, so the kicks aren't all the same kick. */
interface Kit {
  /** Kick: pitch from `f0` falls to `f1` over `drop` s, decays over `dec` s; `drive` tanh amount; `click` level and its high-pass. */
  kick: { f0: number; f1: number; drop: number; dec: number; drive: number; click: number; clickF: number; wave?: OscillatorType };
  /** Snare: tonal body (f0 → f1, `body` level), noise band at `band` (Q `q`) decaying over `dec`, sizzle level `top`. */
  snare: { f0: number; f1: number; body: number; band: number; q: number; dec: number; top: number };
  /** Hats: high-pass and decay multiplier. */
  hat: { f: number; dec: number };
}

const KIT_909: Kit = {
  kick: { f0: 190, f1: 48, drop: 0.09, dec: 0.32, drive: 2.2, click: 0.25, clickF: 2500 },
  snare: { f0: 240, f1: 160, body: 0.7, band: 2600, q: 0.6, dec: 0.14, top: 0.5 },
  hat: { f: 8500, dec: 1 },
};

export abstract class Base implements Song {
  abstract bpm: number;
  out: GainNode;
  tail?: AudioNode;
  /** The song's own sends into the shared reverb and echo, so it can be unplugged from them when it ends. */
  protected verb: GainNode;
  protected echo: GainNode;
  constructor(protected ctx: AudioContext, protected noiseBuf: AudioBuffer, protected m: Music) {
    this.out = ctx.createGain();
    this.verb = ctx.createGain();
    this.verb.connect(m.verb);
    this.echo = ctx.createGain();
    this.echo.connect(m.echo);
  }
  abstract step(n: number, t: number): void;
  stop(t: number) {
    setTimeout(() => {
      this.out.disconnect();
      this.tail?.disconnect();
      this.verb.disconnect();
      this.echo.disconnect();
    }, Math.max(0, (t - this.ctx.currentTime) * 1000));
  }

  /**
   * Unplug a voice (its last node, `end`) when its source finishes. Every note needs this: finished nodes left
   * plugged in go on costing the audio thread until the garbage collector finds them.
   */
  protected free(src: AudioScheduledSourceNode, end: AudioNode) {
    src.onended = () => end.disconnect();
  }

  protected get beat() { return 60 / this.bpm; }

  protected env(g: AudioParam, t: number, a: number, peak: number, d: number) {
    peak = Math.max(0.0002, peak); // an exponential ramp to 0 throws
    g.setValueAtTime(0.0001, t);
    g.exponentialRampToValueAtTime(peak, t + a);
    g.exponentialRampToValueAtTime(peak * 0.01, t + a + d);
    g.linearRampToValueAtTime(0, t + a + d + 0.02);
  }

  /** A send off the dry path, for one voice (verb and echo amounts). */
  protected bus(verb = 0, echo = 0) {
    const g = this.ctx.createGain();
    g.connect(this.out);
    if (verb) {
      const s = this.ctx.createGain();
      s.gain.value = verb;
      g.connect(s).connect(this.verb);
    }
    if (echo) {
      const s = this.ctx.createGain();
      s.gain.value = echo;
      g.connect(s).connect(this.echo);
    }
    return g;
  }

  protected kit: Kit = KIT_909;
  private driveCurve: Float32Array<ArrayBuffer> | null = null;

  /** Kick, from the track's kit: a falling oscillator with a click on top, driven (so phone speakers hear it). */
  protected kick(t: number, vol = 1) {
    const K = this.kit.kick;
    const c = this.ctx;
    this.m.kicked(t, vol);
    const o = c.createOscillator();
    o.type = K.wave ?? 'sine';
    o.frequency.setValueAtTime(K.f0, t);
    o.frequency.exponentialRampToValueAtTime(K.f1, t + K.drop);
    const g = c.createGain();
    this.env(g.gain, t, 0.001, 0.9 * vol, K.dec);
    if (!this.driveCurve) {
      const k = new Float32Array(256);
      for (let i = 0; i < 256; i++) { const x = (i / 255) * 2 - 1; k[i] = Math.tanh(x * K.drive) / Math.tanh(K.drive); }
      this.driveCurve = k;
    }
    const drive = c.createWaveShaper();
    drive.curve = this.driveCurve;
    o.connect(drive).connect(g).connect(this.out);
    o.start(t);
    o.stop(t + K.dec + 0.1);
    this.free(o, g);
    if (K.click) this.noiseHit(t, 'highpass', K.clickF, 0.012, K.click * vol);
  }

  protected noiseHit(t: number, type: BiquadFilterType, f: number, d: number, vol: number, q = 0.7, dest: AudioNode = this.out) {
    const c = this.ctx;
    const s = c.createBufferSource();
    s.buffer = this.noiseBuf;
    const fl = c.createBiquadFilter();
    fl.type = type;
    fl.frequency.value = f;
    fl.Q.value = q;
    const g = c.createGain();
    this.env(g.gain, t, 0.001, vol, d);
    s.connect(fl).connect(g).connect(dest);
    s.start(t, Math.random() * 0.8);
    s.stop(t + d + 0.05);
    this.free(s, g);
  }

  /** Snare: a tonal body under a burst of noise. */
  protected snare(t: number, vol: number, dest: AudioNode = this.out) {
    const S = this.kit.snare;
    const c = this.ctx;
    const o = c.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(S.f0, t);
    o.frequency.exponentialRampToValueAtTime(S.f1, t + 0.08);
    const g = c.createGain();
    this.env(g.gain, t, 0.001, vol * S.body, 0.1);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + 0.15);
    this.free(o, g);
    this.noiseHit(t, 'bandpass', S.band, S.dec, vol, S.q, dest);
    if (S.top) this.noiseHit(t, 'highpass', 6000, S.dec * 0.6, vol * S.top, 0.7, dest);
  }

  /** A plain enveloped oscillator note (through an optional lowpass). */
  protected note(t: number, n: number, o: { wave?: OscillatorType; a?: number; d: number; vol: number; cutoff?: number; q?: number; fenv?: number; detune?: number; dest?: AudioNode }) {
    const c = this.ctx;
    const osc = c.createOscillator();
    osc.type = o.wave ?? 'sawtooth';
    osc.frequency.value = midi(n);
    if (o.detune) osc.detune.value = o.detune;
    const g = c.createGain();
    this.env(g.gain, t, o.a ?? 0.003, o.vol, o.d);
    let node: AudioNode = osc;
    if (o.cutoff) {
      const f = c.createBiquadFilter();
      f.type = 'lowpass';
      f.Q.value = o.q ?? 1;
      f.frequency.setValueAtTime(o.cutoff * (o.fenv ?? 1), t);
      if (o.fenv) f.frequency.exponentialRampToValueAtTime(o.cutoff, t + o.d * 0.6);
      node = node.connect(f);
    }
    node.connect(g).connect(o.dest ?? this.out);
    osc.start(t);
    osc.stop(t + (o.a ?? 0.003) + o.d + 0.05);
    this.free(osc, g);
  }

  /** FM bell: glassy, inharmonic. */
  protected bell(t: number, n: number, vol: number, d: number, ratio = 3.5, dest: AudioNode = this.out) {
    const c = this.ctx;
    const f = midi(n);
    const car = c.createOscillator();
    const mod = c.createOscillator();
    const mg = c.createGain();
    car.frequency.value = f;
    mod.frequency.value = f * ratio;
    mg.gain.setValueAtTime(f * 2, t);
    mg.gain.exponentialRampToValueAtTime(f * 0.05, t + d);
    mod.connect(mg).connect(car.frequency);
    const g = c.createGain();
    this.env(g.gain, t, 0.002, vol, d);
    car.connect(g).connect(dest);
    car.start(t);
    mod.start(t);
    car.stop(t + d + 0.05);
    this.free(car, g);
    mod.stop(t + d + 0.05);
  }

  /** Its own tempo-synced echo (the shared one isn't on the beat): returns the send to feed. */
  protected tempoEcho(steps: number, fb: number, tone: number) {
    const c = this.ctx;
    const inp = c.createGain();
    const d = c.createDelay(2);
    d.delayTime.value = (this.beat / 4) * steps;
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = tone;
    f.Q.value = 0.7;
    const g = c.createGain();
    g.gain.value = fb;
    inp.connect(d).connect(f).connect(g).connect(d);
    f.connect(this.out);
    return inp;
  }

  protected hat(t: number, open: boolean, vol: number) {
    const H = this.kit.hat;
    this.noiseHit(t, 'highpass', open ? H.f * 0.82 : H.f, (open ? 0.22 : 0.035) * H.dec, vol);
    this.noiseHit(t, 'bandpass', H.f * 1.18, (open ? 0.15 : 0.02) * H.dec, vol * 0.5, 2);
  }

  protected clap(t: number, vol: number, dest: AudioNode = this.out) {
    for (let i = 0; i < 3; i++) this.noiseHit(t + i * 0.011, 'bandpass', 1300, i === 2 ? 0.16 : 0.012, vol, 1.4, dest);
  }

  private washBus: GainNode | null = null;

  /**
   * The warp wash, shared by every track so they hang together: a ninth chord on `root` (minor or major
   * by where it sits in A minor), slow in, long out, lots of reverb. `bars` is how long it holds.
   */
  protected wash(t: number, root: number, bars: number, o: { vol?: number; ninth?: boolean; open?: number } = {}) {
    if (!this.washBus) this.washBus = this.bus(0.6, 0.15);
    let r = root;
    while (r < 50) r += 12;
    while (r > 57) r -= 12;
    const pc = ((root % 12) + 12) % 12;
    const major = [0, 5, 7, 10].includes(pc); // C, F, G, Bb
    const notes = [r, r + (major ? 4 : 3), r + 7, r + (major ? 11 : 10)];
    if (o.ninth ?? true) notes.push(r + 14);
    const len = this.beat * 4 * bars;
    this.chord(t, notes, { a: 1, hold: Math.max(0.2, len - 0.8), r: 4, vol: o.vol ?? 0.05, cutoff: 450, sweep: 1300 + (o.open ?? 0) * 1500 + this.m.open * 1500, dest: this.washBus });
  }

  /** Sub bass hit: a sine that drops an octave onto the note, a little driven, loud. */
  protected subHit(t: number, n: number, d: number, vol = 0.32) {
    const c = this.ctx;
    const o = c.createOscillator();
    o.frequency.setValueAtTime(midi(n + 12), t);
    o.frequency.exponentialRampToValueAtTime(midi(n), t + 0.08);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.setTargetAtTime(0.0001, t + d, 0.05);
    const sh = c.createWaveShaper();
    sh.curve = SUB_CURVE;
    o.connect(sh).connect(g).connect(this.out);
    o.start(t);
    o.stop(t + d + 0.4);
    this.free(o, g);
  }

  /** A chord of detuned saws through a lowpass that opens slowly: pads and stabs. */
  protected chord(t: number, notes: number[], o: { a: number; hold: number; r: number; vol: number; cutoff: number; sweep?: number; dest: AudioNode; wave?: OscillatorType; detunes?: number[] }) {
    const c = this.ctx;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = 1.5;
    f.frequency.setValueAtTime(o.cutoff, t);
    if (o.sweep) f.frequency.linearRampToValueAtTime(o.sweep, t + o.a + o.hold);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(o.vol, t + o.a);
    g.gain.setValueAtTime(o.vol, t + o.a + o.hold);
    g.gain.exponentialRampToValueAtTime(0.0001, t + o.a + o.hold + o.r);
    f.connect(g).connect(o.dest);
    const end = t + o.a + o.hold + o.r + 0.05;
    for (const n of notes) {
      for (const det of o.detunes ?? [-8, 8]) {
        const osc = c.createOscillator();
        osc.type = o.wave ?? 'sawtooth';
        osc.frequency.value = midi(n);
        osc.detune.value = det + (Math.random() - 0.5) * 4;
        osc.connect(f);
        osc.start(t);
        osc.stop(end);
        this.free(osc, g); // they all end together
      }
    }
  }
}

// ---------------------------------------------------------------- The Crucible: acid techno

interface AcidStep { note: number; on: boolean; accent: boolean; slide: boolean }

/**
 * An acid line: written, not rolled. A rhythm from a few that work, mostly the root with the octave,
 * the minor third, fifth and seventh as the hooks, slides into the jumps, accents off the beat.
 * Seeded, so the slide can foreshadow the very line the Crucible then plays.
 */
function acidLine(seed: number): AcidStep[] {
  const r = rng(seed);
  const rhythms = [
    'x.xx.x.xx.x.xx.x',
    'xx.x.xx.x.xxx.x.',
    'x.x.xx.xx.x.x.xx',
    'x..xx.x.x.xx.x.x',
  ];
  const rh = rhythms[Math.floor(r() * rhythms.length)];
  const hooks = [12, 3, 7, 10, 15, 12, -2];
  const line: AcidStep[] = Array.from({ length: 16 }, (_, i) => ({ note: 45, on: rh[i] === 'x', accent: false, slide: false }));
  // Hooks on three or four of the off-beat notes.
  const offs = line.map((s, i) => (s.on && i % 4 !== 0 ? i : -1)).filter((i) => i >= 0);
  for (let k = 0; k < 4 && offs.length; k++) {
    const i = offs.splice(Math.floor(r() * offs.length), 1)[0];
    line[i].note = 45 + hooks[Math.floor(r() * hooks.length)];
  }
  // Accents off the beat; slides into anything that jumps.
  line.forEach((s, i) => {
    if (!s.on) return;
    s.accent = i % 4 === 2 || (i % 4 === 3 && r() < 0.5) || r() < 0.12;
    const nx = line[(i + 1) % 16];
    s.slide = nx.on && Math.abs(nx.note - s.note) >= 7 && r() < 0.7;
  });
  return line;
}

/** One 303: a held saw → resonant lowpass → amp → drive, gated per step so slides glide. */
class TB303 {
  private osc: OscillatorNode;
  private vcf: BiquadFilterNode;
  private vca: GainNode;
  /** Overall level (for fading the whole line in). */
  level: GainNode;

  constructor(ctx: AudioContext, dest: AudioNode, drive: number) {
    this.osc = ctx.createOscillator();
    this.osc.type = 'sawtooth';
    this.vcf = ctx.createBiquadFilter();
    this.vcf.type = 'lowpass';
    this.vcf.Q.value = 14;
    this.vca = ctx.createGain();
    this.vca.gain.value = 0;
    const sh = ctx.createWaveShaper();
    const k = new Float32Array(512);
    for (let i = 0; i < 512; i++) { const x = (i / 511) * 2 - 1; k[i] = (Math.tanh(x * drive) / Math.tanh(drive)) * 0.8; }
    sh.curve = k;
    this.level = ctx.createGain();
    this.osc.connect(this.vcf).connect(this.vca).connect(sh).connect(this.level).connect(dest);
    this.osc.start();
  }

  /** Play step `p` (after `prev`) at `t`; `st` the step length, `base` the filter's resting cutoff, `env` how far the envelope opens it. */
  play(t: number, p: AcidStep, prev: AcidStep, st: number, base: number, env: number, transpose = 0) {
    if (!p.on) return;
    const f = this.vcf.frequency;
    const a = this.vca.gain;
    const hz = midi(p.note + transpose);
    const glide = prev.on && prev.slide;
    if (glide) this.osc.frequency.linearRampToValueAtTime(hz, t + st * 0.6);
    else this.osc.frequency.setValueAtTime(hz, t);
    if (!glide) {
      a.cancelScheduledValues(t);
      a.setValueAtTime(0, t);
      a.linearRampToValueAtTime(p.accent ? 0.34 : 0.24, t + 0.003);
    }
    const peak = Math.min(9000, base * (p.accent ? env * 1.6 : env));
    f.cancelScheduledValues(t);
    f.setValueAtTime(peak, t);
    f.exponentialRampToValueAtTime(Math.max(110, base), t + (p.accent ? 0.15 : 0.22));
    this.vcf.Q.setValueAtTime(p.accent ? 19 : 13, t);
    if (!p.slide) a.setTargetAtTime(0, t + st * 0.72, 0.012);
  }

  stop(t: number) {
    this.osc.stop(t);
  }
}

/**
 * The Crucible (the anchors fight): acid techno at 135. Four to the floor with a swung shuffle on top,
 * a written 303 line (the same one the slide hinted at) whose filter opens up across the intro and
 * breathes over 32 bars, rim shots and a shaker in the groove, the line walking A–F–G in the peak with
 * stabs, and the breakdown: the wash under the line, a clap roll back into the drop.
 */
/** The core's chords, two bars each over eight: Am, F, G, Em (as shifts from A). */
const CORE_WALK = [0, 0, -4, -4, -2, -2, -5, -5];

class Acid extends Base {
  bpm: number;
  private line: AcidStep[];
  private tb: TB303;
  private tb2: TB303 | null = null;
  private stabBus: GainNode;
  /** The core's trance pad, and the gain the kick pumps it through. */
  private padBus: GainNode | null = null;
  private pump: GainNode | null = null;
  private rnd = rng(Math.floor(Math.random() * 1e9));

  /** The fight inside Kettle: faster, no let-up, the line dirtier, and a second line an octave up. */
  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music, private hard = false) {
    super(ctx, noise, m);
    this.bpm = hard ? 141 : 135;
    // The core: a harder, more driven 909, shorter and punchier.
    if (hard) this.kit = { ...KIT_909, kick: { f0: 230, f1: 50, drop: 0.07, dec: 0.28, drive: 4, click: 0.35, clickF: 3000 } };
    this.line = acidLine(m.acidSeed);
    const acidBus = this.bus(0.08, 0.18);
    this.tb = new TB303(ctx, acidBus, hard ? 5 : 2.5);
    if (hard) {
      const b2 = this.bus(0.15, 0.3);
      this.tb2 = new TB303(ctx, b2, 6);
      this.tb2.level.gain.value = 0.45;
    }
    this.stabBus = this.bus(0.35, 0.35);
    if (hard) {
      this.padBus = this.bus(0.5, 0.2);
      this.pump = ctx.createGain();
      this.pump.connect(this.padBus);
    }
  }

  stop(t: number) {
    this.tb.stop(t);
    this.tb2?.stop(t);
    super.stop(t);
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    const phrase = Math.floor(bar / 8) % 4;
    const inBar = bar % 8;
    const e = Math.max(this.m.energy, this.hard ? 0.9 : 0);
    const st = this.beat / 4;
    const sw = s16 % 2 ? st * 0.12 : 0; // swing on the off sixteenths
    // Mutate a note or a slide every four bars, so it walks rather than jumps.
    if (s16 === 0 && bar > 0 && bar % 4 === 0) {
      const i = Math.floor(this.rnd() * 16);
      const s = this.line[i];
      if (this.rnd() < 0.5) s.slide = !s.slide;
      else if (i % 4) s.note = 45 + [0, 12, 3, 7, 10, 15][Math.floor(this.rnd() * 6)];
    }
    const breakdown = phrase === 3 && e < 0.7;
    const kickOn = !(breakdown && inBar < 6);

    if (kickOn && s16 % 4 === 0) {
      this.kick(t, this.hard ? 1.15 : 1);
      // The pad pumps: ducked on the kick, swelling back up through the beat.
      if (this.pump) {
        const g = this.pump.gain;
        g.cancelScheduledValues(t);
        g.setValueAtTime(0.15, t + 0.005);
        g.linearRampToValueAtTime(1, t + this.beat * 0.85);
      }
    }
    // Hats: off-beat opens, swung sixteenths with accents.
    if (s16 % 4 === 2) this.hat(t + sw, phrase > 0 || e > 0.4, 0.16);
    else if (phrase > 0 || e > 0.3) this.hat(t + sw, false, s16 % 2 ? 0.045 : 0.08);
    if ((phrase === 1 || phrase === 2 || e > 0.55) && (s16 === 4 || s16 === 12) && kickOn) this.clap(t, 0.32);
    // Groove percussion: rim shots on a 3-3-2 and a shaker.
    if ((phrase === 1 || phrase === 2) && [3, 6, 10, 13].includes(s16)) this.noiseHit(t + sw, 'bandpass', 1900, 0.025, 0.12, 4);
    if (phrase > 0 && !breakdown) this.noiseHit(t + sw, 'bandpass', 7500, 0.03, s16 % 2 ? 0.02 : 0.035, 1.5);
    if (this.hard && s16 % 2 === 0) this.noiseHit(t, 'bandpass', 6000, 0.08, s16 % 4 === 2 ? 0.05 : 0.03, 3); // ride
    // Building out of the breakdown: a roll that tightens into the drop.
    if (phrase === 3 && inBar >= 6 && s16 % (inBar === 7 && s16 >= 8 ? 1 : 2) === 0) this.clap(t, 0.08 + (s16 / 16) * 0.2);

    // The line: in the peak it walks A, F, G. In the core it rides the pad's chords the whole way: Am, F, G, Em.
    const tr = this.hard ? (phrase === 0 && inBar < 4 ? 0 : CORE_WALK[inBar]) : phrase === 2 ? [0, 0, 0, 0, -4, -4, -2, -2][inBar] : 0;
    const p = this.line[s16];
    const prev = this.line[(s16 + 15) % 16];
    const sweep = 0.5 + 0.5 * Math.sin((n / (16 * 32)) * Math.PI * 2 - Math.PI / 2); // breathes over 32 bars
    const intro = phrase === 0 && !this.hard ? 0.25 + 0.75 * (inBar / 7) : 1; // opens up across the intro
    const base = (160 + 1300 * sweep * (0.4 + 0.6 * Math.max(e, phrase === 2 ? 0.8 : 0.3))) * intro + this.m.open * 2500;
    this.tb.play(t + sw, p, prev, st, base, 2.6, tr);
    // The core: a second line, an octave up and a beat behind, screaming.
    if (this.tb2 && !breakdown) {
      const q = this.line[(s16 + 12) % 16];
      const qp = this.line[(s16 + 11) % 16];
      this.tb2.play(t + sw, q, qp, st, base * 1.4, 3, tr + 12);
    }

    // Peak phrase (or busy moments): chord stabs on the off-beats, washed in echo, following the walk.
    if ((phrase === 2 || e > 0.75) && (s16 === 6 || s16 === 14) && bar % 2 === 1) {
      const r = 57 + tr;
      const major = tr === -4 || tr === -2;
      this.chord(t, [r, r + (major ? 4 : 3), r + 7, r + 10], { a: 0.004, hold: 0.04, r: 0.25, vol: 0.06, cutoff: 2400, sweep: 900, dest: this.stabBus });
    }
    // The core's pad: big detuned saws on the chord, two bars each, swelling, filter opening with the fight.
    if (this.pump && s16 === 0 && inBar % 2 === 0) {
      const root = 57 + tr;
      const major = tr === -4 || tr === -2;
      const r = root < 55 ? root + 12 : root;
      const notes = [r - 12, r, r + (major ? 4 : 3), r + 7, r + 12, r + 12 + (major ? 4 : 3)];
      const len = this.beat * 8;
      this.chord(t, notes, { a: 0.25, hold: len - 0.35, r: 0.6, vol: 0.018, cutoff: 900 + e * 900, sweep: 2600 + e * 2400 + this.m.open * 2000, dest: this.pump, detunes: [-22, -9, 0, 9, 22] });
    }
    // The wash: the breakdown's bed, and a quieter one under the peak (on the walk's chords).
    if (breakdown && s16 === 0 && inBar % 4 === 0) this.wash(t, inBar % 8 < 4 ? 57 : 53, 4, { vol: 0.05 });
    if (phrase === 2 && s16 === 0 && inBar % 2 === 0) this.wash(t, 57 + tr, 2, { vol: 0.025, open: 0.5 });
  }
}

// ---------------------------------------------------------------- warps: Detroit washes

/**
 * Between worlds: drifting minor-seventh and ninth washes, Detroit style. No kick: a soft sub on the
 * chord root, a slow filter sweep breathing through the pads, distant bleeps in the echo, a tick of hat.
 */
class Drift extends Base {
  bpm = 96;
  private padBus: GainNode;
  private bleepBus: GainNode;
  private r = rng(Math.floor(Math.random() * 1e9));
  private chords = [
    [57, 60, 64, 67, 71], // Am9
    [53, 57, 60, 64, 67], // Fmaj9
    [50, 53, 57, 60, 64], // Dm9
    [52, 55, 59, 62, 66], // Em7(9)
  ];

  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music) {
    super(ctx, noise, m);
    this.padBus = this.bus(0.6, 0.15);
    this.bleepBus = this.bus(0.4, 0.6);
    // Amniotic: the whole track heard from inside, through a dark lowpass that breathes slowly.
    this.muffle = ctx.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = 300;
    this.muffle.Q.value = 0.7;
    this.out.connect(this.muffle);
    this.tail = this.muffle;
  }
  private muffle: BiquadFilterNode;

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    // A chord per bar (warps are short): in at once, released long so each one washes into the next,
    // and the last into the arrival.
    const len = this.beat * 4;
    if (n % 16 === 0) {
      // Breathe: in and out over two bars.
      this.muffle.frequency.setTargetAtTime(bar % 2 === 0 ? 380 : 220, t, len * 0.45);
      const ch = this.chords[(n / 16) % this.chords.length];
      const sweep = 1100 + 600 * Math.sin(bar * 0.9) + this.m.open * 2000;
      this.chord(t, ch, { a: n === 0 ? 0.4 : 0.9, hold: len - 0.6, r: 4.5, vol: 0.075, cutoff: 450, sweep, dest: this.padBus });
      // Sub on the root, two octaves down.
      const c = this.ctx;
      const o = c.createOscillator();
      o.frequency.value = midi(ch[0] - 24);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.12, t + 0.5);
      g.gain.setValueAtTime(0.12, t + len - 0.3);
      g.gain.exponentialRampToValueAtTime(0.0001, t + len + 1);
      o.connect(g).connect(this.out);
      o.start(t);
      o.stop(t + len + 1.1);
      this.free(o, g);
    }
    // Hats: a quiet tick on the off-beats, joining as it goes.
    if (s16 % 4 === 2 && bar >= 1) this.hat(t, false, 0.035);
    // Bleeps: now and then, a note from the chord, high up, into the echo.
    if (s16 % 2 === 0 && this.r() < 0.09) {
      const ch = this.chords[Math.floor(n / 16) % this.chords.length];
      const note = ch[Math.floor(this.r() * ch.length)] + 24;
      const c = this.ctx;
      const o = c.createOscillator();
      o.type = 'square';
      o.frequency.value = midi(note);
      const f = c.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 2200;
      const g = c.createGain();
      this.env(g.gain, t, 0.003, 0.03, 0.18);
      o.connect(f).connect(g).connect(this.bleepBus);
      o.start(t);
      o.stop(t + 0.25);
      this.free(o, g);
    }
  }
}

// ---------------------------------------------------------------- Halo: drum and bass

/**
 * Halo (swarms and dashers): drum and bass at 172. A two-step break with ghost snares, a reese bass (two
 * detuned saws and a sub, its filter rolling slowly), and a high pad when things heat up.
 */
class Jungle extends Base {
  protected kit: Kit = { kick: { f0: 170, f1: 58, drop: 0.05, dec: 0.2, drive: 3, click: 0.4, clickF: 3500 }, snare: { f0: 260, f1: 190, body: 0.9, band: 3200, q: 0.9, dec: 0.18, top: 0.8 }, hat: { f: 7500, dec: 1.3 } };
  bpm = 172;
  private reese: OscillatorNode[] = [];
  private rf: BiquadFilterNode;
  private roots = [45, 41, 43, 40];

  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music) {
    super(ctx, noise, m);
    this.rf = ctx.createBiquadFilter();
    this.rf.type = 'lowpass';
    this.rf.Q.value = 4;
    this.rf.frequency.value = 400;
    const g = ctx.createGain();
    g.gain.value = 0.16;
    for (const det of [-14, 14]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.detune.value = det;
      o.frequency.value = midi(45);
      o.connect(this.rf);
      o.start();
      this.reese.push(o);
    }
    this.rf.connect(g).connect(this.out);
    this.bass = ctx.createOscillator();
    this.bass.frequency.value = midi(33);
    const sh = ctx.createWaveShaper();
    sh.curve = SUB_CURVE;
    this.bassG = ctx.createGain();
    this.bassG.gain.value = 0;
    this.bass.connect(sh).connect(this.bassG).connect(this.out);
    this.bass.start();
  }

  /**
   * Two-bar sub lines, against the break rather than on it: [step, semitones off the root, length in
   * steps, glide in]. Rests between, octave jumps, slides up and down.
   */
  private static lines: [number, number, number, number?][][] = [
    [[0, 0, 6], [6, 0, 2], [10, 3, 4, 1], [16, 0, 3], [22, -2, 4], [27, 5, 3, 1], [30, 7, 2, 1]],
    [[0, 0, 10], [11, 12, 2, 1], [14, 0, 6, 1], [22, 3, 3], [26, -5, 6, 1]],
    [[0, 0, 4], [4, 0, 2], [7, 7, 3], [12, 5, 4, 1], [18, 0, 8], [28, 3, 4, 1]],
    [[0, 0, 3], [3, 0, 3], [8, -2, 6, 1], [16, 0, 2], [19, 0, 5], [26, 7, 2], [28, 5, 4, 1]],
  ];
  root(n: number) { return this.roots[Math.floor(n / 32) % 4]; }

  private lineIx = 0;
  private bass: OscillatorNode;
  private bassG: GainNode;

  /** A sub note: hard in with a little drop for punch, or gliding from wherever the last one was. */
  private bassNote(t: number, n: number, d: number, glide: boolean) {
    const f = this.bass.frequency;
    const g = this.bassG.gain;
    f.cancelScheduledValues(t);
    g.cancelScheduledValues(t);
    if (glide) f.setTargetAtTime(midi(n), t, 0.04);
    else {
      f.setValueAtTime(midi(n + 3), t);
      f.setTargetAtTime(midi(n), t, 0.015);
      g.setValueAtTime(0, t);
    }
    g.setTargetAtTime(0.36, t, 0.005);
    g.setTargetAtTime(0, t + d * 0.9, 0.03);
  }

  stop(t: number) {
    this.bass.stop(t);
    for (const o of this.reese) o.stop(t);
    super.stop(t);
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    const e = this.m.energy;
    const fill = bar % 4 === 3;
    // Break.
    if (s16 === 0 || s16 === 10 || (fill && s16 === 11)) this.kick(t, 0.9);
    if (s16 === 4 || s16 === 12 || (fill && s16 === 14)) this.snare(t, 0.5);
    if ([7, 9, 15].includes(s16) && (e > 0.3 || bar % 2)) this.snare(t, 0.1);
    if (s16 % 2 === 0) this.hat(t, s16 === 6 && e > 0.5, 0.07);
    else if (e > 0.4) this.hat(t, false, 0.03);
    // Reese: a root per two bars, the filter rolling.
    if (s16 === 0 && bar % 2 === 0) {
      const r = this.roots[(bar / 2) % this.roots.length];
      for (const o of this.reese) o.frequency.setTargetAtTime(midi(r), t, 0.02);
    }
    // Sub: its own two-bar line, off the break, with glides.
    const pos = n % 32;
    const sec = Math.floor(bar / 2) % 4; // which two bars of the eight
    const pat = Jungle.lines[sec === 3 ? (this.lineIx + 1) % Jungle.lines.length : this.lineIx];
    if (pos === 0 && sec === 0 && bar > 0) this.lineIx = (this.lineIx + 1 + Math.floor(Math.random() * 2)) % Jungle.lines.length;
    const ev = pat.find((x) => x[0] === pos);
    if (ev) this.bassNote(t, this.roots[Math.floor(bar / 2) % this.roots.length] - 12 + ev[1], ev[2] * (this.beat / 4), ev[3] === 1);
    const lfo = 0.5 + 0.5 * Math.sin(n * 0.09);
    this.rf.frequency.setTargetAtTime(220 + lfo * (500 + e * 900) + this.m.open * 1500, t, 0.05);
    // The wash: the second half of every sixteen bars, or all the time once it's busy.
    if (s16 === 0 && bar % 2 === 0 && (bar % 16 >= 8 || e > 0.6)) this.wash(t, this.roots[(bar / 2) % this.roots.length], 2, { vol: 0.04, open: e });
  }
}

// ---------------------------------------------------------------- Hollow (and Mire above it): deep interior

/**
 * The hollow inside Mire: dark, cavernous electro at 128, abstract rather than tuneful. Inside a shell:
 * a low drone of A and E with a cold cluster of air above it, wind moaning through a resonant band,
 * the shell itself ringing when struck, a slow two-note bass that leans on the flat second, a sparse 808
 * boom and claps far off in the reverb, metallic ticks thrown into the dotted echo, sonar, and the hull
 * groaning now and then. No melody.
 *
 * Mire, the surface over it, plays the same piece in the open (`surface`): the same drone, bass and key,
 * but the drums are close and driving (a steadier kick, claps, sixteenth hats), the drone and the air
 * brighter, the wind wider and louder, a faint pulse in the echo, the shell heard only now and then.
 */
class Electro extends Base {
  bpm = 128;
  protected kit: Kit = {
    kick: { f0: 120, f1: 44, drop: 0.06, dec: 0.7, drive: 1.2, click: 0.1, clickF: 3000 },
    snare: { f0: 200, f1: 150, body: 0.5, band: 1500, q: 0.8, dec: 0.14, top: 0.2 },
    hat: { f: 9000, dec: 0.6 },
  };
  private r = rng(Math.floor(Math.random() * 1e9));
  private deep: GainNode;
  private room: GainNode;
  private far: GainNode;
  private nodes: AudioScheduledSourceNode[] = [];
  private bass: OscillatorNode;
  private bf: BiquadFilterNode;
  private bg: GainNode;
  private droneF: BiquadFilterNode;
  private air: GainNode;
  private wind: BiquadFilterNode;
  private windG: GainNode;
  private shell: GainNode;
  private muffle: BiquadFilterNode | null = null;
  /** Two-bar bass: [step, semitones off A1, length in steps, glide]. */
  private static bassline: [number, number, number, number?][] = [
    [0, 0, 6], [8, 0, 2], [11, 1, 3, 1], [14, 0, 2],
    [16, 0, 6], [24, 0, 2], [26, -2, 2], [28, 0, 4, 1],
  ];

  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music, private surface = false) {
    super(ctx, noise, m);
    // Inside: the whole track behind a lowpass, as if heard through the shell.
    if (!surface) {
      this.muffle = ctx.createBiquadFilter();
      this.muffle.type = 'lowpass';
      this.muffle.frequency.value = 1100;
      this.muffle.Q.value = 0.5;
      this.out.connect(this.muffle);
      this.tail = this.muffle;
    }
    this.deep = this.tempoEcho(3, 0.6, 900);
    const ds = ctx.createGain();
    ds.gain.value = 0.6;
    this.deep.connect(ds).connect(this.verb);
    this.room = this.bus(surface ? 0.12 : 0.45, 0); // drums: in a big space (or close, out in the open)
    // Far away: dull, almost all reverb.
    this.far = ctx.createGain();
    const fl = ctx.createBiquadFilter();
    fl.type = 'lowpass';
    fl.frequency.value = 1800;
    const fd = ctx.createGain();
    fd.gain.value = 0.35;
    const fv = ctx.createGain();
    fv.gain.value = 1;
    this.far.connect(fl);
    fl.connect(fd).connect(this.out);
    fl.connect(fv).connect(this.verb);
    // Bass: a held saw, low and dark.
    this.bass = ctx.createOscillator();
    this.bass.type = 'sawtooth';
    this.bf = ctx.createBiquadFilter();
    this.bf.type = 'lowpass';
    this.bf.Q.value = 4;
    this.bf.frequency.value = 200;
    this.bg = ctx.createGain();
    this.bg.gain.value = 0;
    this.bass.connect(this.bf).connect(this.bg).connect(this.out);
    this.nodes.push(this.bass);
    // Drone: A and E, low, through a slow-breathing lowpass.
    this.droneF = ctx.createBiquadFilter();
    this.droneF.type = 'lowpass';
    this.droneF.frequency.value = 260;
    this.droneF.Q.value = 2;
    const dg = ctx.createGain();
    dg.gain.value = 0.05;
    this.droneF.connect(dg).connect(this.out);
    const dv = ctx.createGain();
    dv.gain.value = 0.5;
    dg.connect(dv).connect(this.verb);
    for (const [n, det] of [[33, -6], [33, 6], [40, 0], [45, 3]] as [number, number][]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = midi(n);
      o.detune.value = det;
      o.connect(this.droneF);
      this.nodes.push(o);
    }
    // Air: a cold cluster (A, B flat, E) way up, barely there, swelling.
    this.air = ctx.createGain();
    this.air.gain.value = 0;
    const av = ctx.createGain();
    av.gain.value = 1;
    this.air.connect(av).connect(this.verb);
    for (const n of [69, 70, 76]) {
      const o = ctx.createOscillator();
      o.frequency.value = midi(n);
      o.detune.value = (Math.random() - 0.5) * 10;
      o.connect(this.air);
      this.nodes.push(o);
    }
    // Wind: noise through a narrow band that wanders.
    const ws = ctx.createBufferSource();
    ws.buffer = noise;
    ws.loop = true;
    this.wind = ctx.createBiquadFilter();
    this.wind.type = 'bandpass';
    this.wind.Q.value = surface ? 3.5 : 9;
    this.wind.frequency.value = 600;
    this.windG = ctx.createGain();
    this.windG.gain.value = 0;
    ws.connect(this.wind).connect(this.windG);
    this.windG.connect(this.out);
    const wv = ctx.createGain();
    wv.gain.value = 0.8;
    this.windG.connect(wv).connect(this.verb);
    this.nodes.push(ws);
    // The shell: a comb (short delay with feedback) tuned to A, rung by noise bursts.
    this.shell = ctx.createGain();
    const d = ctx.createDelay(0.1);
    d.delayTime.value = 1 / 110;
    const fb = ctx.createGain();
    fb.gain.value = 0.88;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 2500;
    damp.Q.value = -6; // no resonant bump: with one, the loop gain passes 1 and it runs away
    this.shell.connect(d);
    d.connect(damp).connect(fb).connect(d);
    const so = ctx.createGain();
    so.gain.value = 0.25;
    damp.connect(so);
    so.connect(this.deep);
    so.connect(this.out);
    for (const nd of this.nodes) nd.start();
  }

  stop(t: number) {
    for (const nd of this.nodes) nd.stop(t);
    super.stop(t);
  }

  /** 808 boom into the room. */
  private boom(t: number, vol: number) {
    const o = this.out;
    this.out = this.room;
    this.kick(t, vol);
    this.out = o;
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    const e = this.m.energy;
    const phrase = Math.floor(bar / 8) % 4;
    const inBar = bar % 8;
    const st = this.beat / 4;
    const r = this.r;
    const S = this.surface;
    const drums = S ? phrase !== 3 || inBar >= 6 : phrase === 1 || phrase === 2 || (phrase === 0 && inBar >= 4 && e > 0.3);
    // Drone breathing (32 bars), air swelling (8), wind wandering.
    if (s16 === 0) {
      const br = 0.5 + 0.5 * Math.sin((bar / 32) * Math.PI * 2);
      this.muffle?.frequency.setTargetAtTime(900 + 500 * br + e * 400 + this.m.open * 4000, t, 2);
      this.droneF.frequency.setTargetAtTime((S ? 320 : 180) + (S ? 600 : 380) * br + e * 300 + this.m.open * 1500, t, 1.5);
      const sw = Math.sin(((bar % 8) / 8) * Math.PI);
      this.air.gain.setTargetAtTime((phrase === 3 ? 0.012 : 0.006) * (S ? 1.8 : 1) * sw, t, 1);
      this.wind.frequency.setTargetAtTime((S ? 500 : 300) + r() * (S ? 2500 : 1000), t, this.beat * 2);
      this.windG.gain.setTargetAtTime((S ? 0.09 : 0.06) + (phrase === 3 ? 0.06 : 0) + r() * 0.04, t, this.beat * 2);
    }
    // Drums: a sparse, broken 808 and distant claps.
    if (drums && S) {
      // Out in the open: close and driving.
      const kicks = bar % 2 ? [0, 6, 8, 11] : [0, 6, 10];
      if (kicks.includes(s16)) this.boom(t, 0.95);
      if (s16 === 4 || s16 === 12) this.clap(t, 0.45);
      if (s16 % 2 === 0 || e > 0.5) this.hat(t + (s16 % 2 ? st * 0.12 : 0), s16 % 4 === 2 && bar % 2 === 1, [0.06, 0.02, 0.045, 0.025][s16 % 4]);
    } else if (drums) {
      const kicks = bar % 2 ? [0, 3, 10] : [0, 10];
      if (kicks.includes(s16)) this.boom(t, 0.85);
      if (s16 === 12 || (s16 === 4 && bar % 2)) this.clap(t, 0.3, this.far);
    } else if (s16 === 0 && bar % 4 === 0) this.boom(t, 0.5);
    // The pulse (surface only): a faint A on the eighths, into the echo, swelling with the phrases.
    if (S && s16 % 2 === 0 && phrase !== 3) this.note(t, 69, { wave: 'sine', a: 0.003, d: st * 0.8, vol: 0.01 + [0.004, 0.01, 0.018, 0][phrase] + e * 0.01, dest: this.deep });
    // Ticks: tiny, metallic, at a few fixed pitches, scattered into the echo; denser in the middle.
    const tickP = phrase === 2 ? 0.35 : phrase === 1 ? 0.22 : 0.12;
    if (r() < tickP) {
      const f = [2400, 3300, 5100, 6800][Math.floor(r() * 4)];
      this.noiseHit(t + (s16 % 2 ? st * 0.12 : 0), 'bandpass', f, 0.015, 0.06, 14, this.deep);
    }
    if (drums && !S && s16 % 2 === 0) this.noiseHit(t, 'highpass', 9500, 0.01, s16 % 4 === 2 ? 0.03 : 0.015);
    // Bass: slow, two notes, leaning on the flat second.
    if (phrase !== 3 || inBar >= 6) {
      const ev = Electro.bassline.find((x) => x[0] === n % 32);
      if (ev) {
        const f = this.bass.frequency;
        if (ev[3]) f.setTargetAtTime(midi(33 + ev[1]), t, 0.06);
        else f.setValueAtTime(midi(33 + ev[1]), t);
        const top = (S ? 380 : 260) + [0, 120, 350, 0][phrase] + e * 400 + this.m.open * 1000;
        const bf = this.bf.frequency;
        bf.cancelScheduledValues(t);
        bf.setValueAtTime(top, t);
        bf.setTargetAtTime(140, t + 0.01, 0.2);
        const g = this.bg.gain;
        g.cancelScheduledValues(t);
        if (!ev[3]) g.setValueAtTime(0, t);
        g.setTargetAtTime(0.14, t, 0.01);
        g.setTargetAtTime(0, t + ev[2] * st * 0.9, 0.05);
      }
    }
    // The shell rings: struck on the bar in the peak, now and then otherwise.
    if (s16 === 0 && (S ? bar % 8 === 4 : phrase === 2 ? bar % 2 === 0 : r() < 0.12)) this.noiseHit(t, 'bandpass', 1200, 0.02, S ? 0.3 : 0.5, 1, this.shell);
    // Sonar, far off.
    if (s16 === 0 && bar % 4 === 2) this.note(t, 93, { wave: 'sine', a: 0.002, d: 1.2, vol: 0.02, dest: this.deep });
    // The hull groans: a low slow bend every eight bars.
    if (s16 === 0 && inBar === 5) {
      const c = this.ctx;
      const o = c.createOscillator();
      o.type = 'triangle';
      o.frequency.setValueAtTime(midi(28), t);
      o.frequency.linearRampToValueAtTime(midi(26.5), t + this.beat * 6);
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 300;
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.09, t + this.beat * 2);
      g.gain.linearRampToValueAtTime(0, t + this.beat * 6);
      o.connect(lp).connect(g).connect(this.far);
      o.start(t);
      o.stop(t + this.beat * 6 + 0.1);
      this.free(o, g);
    }
    // The breakdown: the wash, cold, under the drone.
    if (phrase === 3 && s16 === 0 && bar % 4 === 0) this.wash(t, 45, 4, { vol: 0.03 });
  }
}

// ---------------------------------------------------------------- Kettle: UK bleep

/**
 * Kettle: Sheffield bleep and bass at 122. A spare 808 kick, a sub that drops an octave and shakes the
 * room, pure sine bleeps in short call-and-answer figures, rimshots and a tambourine, lots of space.
 */
class Bleep extends Base {
  protected kit: Kit = { kick: { f0: 140, f1: 44, drop: 0.07, dec: 0.5, drive: 1.4, click: 0.12, clickF: 2000 }, snare: { f0: 220, f1: 170, body: 0.5, band: 1700, q: 1.5, dec: 0.08, top: 0.2 }, hat: { f: 9500, dec: 0.7 } };
  bpm = 122; // (Kettle's first wave waits two bars of this: see world.ts)
  private r = rng(Math.floor(Math.random() * 1e9));
  private bleepBus: GainNode;
  private figs: number[][] = [];
  private roots = [33, 33, 31, 36];
  root(n: number) { return this.roots[Math.floor(n / 32) % 4]; }

  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music) {
    super(ctx, noise, m);
    this.bleepBus = this.bus(0.15, 0.25);
    this.roll();
  }

  private roll() {
    const r = this.r;
    const scale = [69, 72, 74, 76, 79, 81, 84];
    // Two short figures, call and answer: step offsets within a bar, each with a note or a rest.
    this.figs = [0, 1].map(() => Array.from({ length: 8 }, () => (r() < 0.6 ? scale[Math.floor(r() * scale.length)] : 0)));
  }

  /** The bleep: a sine with a hard, short envelope and a touch of square underneath. */
  private bleep(t: number, n: number, vol: number) {
    this.note(t, n, { wave: 'sine', a: 0.001, d: 0.11, vol, dest: this.bleepBus });
    this.note(t, n - 12, { wave: 'square', a: 0.001, d: 0.05, vol: vol * 0.15, cutoff: 1500, dest: this.bleepBus });
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    const e = this.m.energy;
    if (n > 0 && n % 256 === 0) this.roll();
    if (s16 % 4 === 0) this.kick(t, 0.65);
    if (s16 === 4 || s16 === 12) this.noiseHit(t, 'bandpass', 1700, 0.03, 0.22, 3); // rimshot
    if (s16 % 4 === 2) this.hat(t, false, 0.05);
    if (e > 0.35 && s16 % 2 === 1) this.noiseHit(t, 'bandpass', 7000, 0.05, 0.04, 1.5); // tambourine
    // Bass: on the one and the off-beat of two, roots move every two bars.
    const root = this.root(n);
    if (s16 === 0) this.subHit(t, root, this.beat * 1.2);
    if (s16 === 6) this.subHit(t, root, this.beat * 0.4);
    if (s16 === 10 && bar % 2) this.subHit(t, root + 7, this.beat * 0.4);
    // The wash, in the back half of every sixteen bars.
    if (s16 === 0 && bar % 16 >= 8 && bar % 2 === 0) this.wash(t, root, 2, { vol: 0.04 });
    // Bleeps: the call on odd bars, the answer on even, eighth notes; thicker as it gets busy.
    if (s16 % 2 === 0 && !this.m.led && (bar % 4 !== 3 || e > 0.5)) {
      const f = this.figs[bar % 2][s16 / 2];
      if (f) this.bleep(t, f, 0.07);
    }
    if (e > 0.6 && !this.m.led && s16 % 2 === 1 && this.r() < 0.25) this.bleep(t, 96, 0.03);
  }
}

// ---------------------------------------------------------------- Vane: goa trance

/**
 * Vane: goa trance at 145. Four to the floor with the rolling bass on every sixteenth the kick isn't, a
 * sixteenth-note arpeggio in A Phrygian through a slow resonant sweep, risers every eight bars.
 */
class Goa extends Base {
  protected kit: Kit = { kick: { f0: 160, f1: 42, drop: 0.11, dec: 0.38, drive: 1.8, click: 0.2, clickF: 2200 }, snare: { f0: 230, f1: 160, body: 0.6, band: 2400, q: 0.7, dec: 0.16, top: 0.5 }, hat: { f: 8000, dec: 1.1 } };
  bpm = 145;
  private arpBus: GainNode;
  private scale = [57, 58, 60, 62, 64, 65, 67, 69];
  private riffs = [[0, 7, 3, 7, 1, 7, 3, 5], [0, 4, 7, 4, 2, 5, 7, 5]];
  private roots = [45, 45, 46, 43];
  root(n: number) { return this.roots[Math.floor(n / 16) % 4]; }

  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music) {
    super(ctx, noise, m);
    this.arpBus = this.bus(0.25, 0.4);
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    const e = this.m.energy;
    const phrase = Math.floor(bar / 8) % 4;
    const drop = phrase !== 3 || e > 0.7;
    if (drop && s16 % 4 === 0) this.kick(t, 0.95);
    // Rolling bass: da-da-da between the kicks.
    if (s16 % 4 !== 0) {
      const root = this.roots[bar % 4];
      this.note(t, root, { wave: 'sawtooth', d: 0.08, vol: drop ? 0.2 : 0.1, cutoff: 300 + e * 300 + this.m.open * 800, fenv: 4, q: 3 });
    }
    if (s16 % 4 === 2) this.hat(t, e > 0.4, 0.1);
    if (drop && (s16 === 4 || s16 === 12) && phrase > 0) this.clap(t, 0.75);
    // The arp: on through everything, its filter breathing over sixteen bars.
    const riff = this.riffs[Math.floor(bar / 4) % 2];
    const nt = this.scale[riff[s16 % 8]] + (s16 >= 8 && bar % 2 ? 12 : 0);
    const sweep = 600 + 2600 * (0.5 + 0.5 * Math.sin((n / 256) * Math.PI * 2)) * (0.5 + e * 0.5);
    this.note(t, nt, { wave: 'square', d: 0.1, vol: this.m.led ? 0.028 : 0.05, cutoff: sweep, q: 6, dest: this.arpBus });
    // The wash in the breakdown phrase.
    if (phrase === 3 && s16 === 0 && bar % 4 === 0) this.wash(t, 45, 4, { vol: 0.045, ninth: false });
    // Riser into each phrase.
    if (bar % 8 === 6 && s16 === 0) this.noiseHit(t, 'bandpass', 800, this.beat * 8, 0.06, 3);
  }
}

// ---------------------------------------------------------------- Crown: hypnotic techno

/**
 * Crown (the giant): dark, hypnotic techno at 132, the start of the run home. A deep kick with a rumble
 * rolling off it; a driving bassline between the kicks; a big slow pad holding A minor; the dotted stab
 * loop through an echo whose filter sweeps over minutes, and a second stab answering it on the chords;
 * hats, shaker and ride building through the phrases; toms and a pulsing high note in the peak, with a siren
 * sliding up; the wash in the break.
 */
class Loop extends Base {
  bpm = 132;
  protected kit: Kit = {
    kick: { f0: 150, f1: 44, drop: 0.09, dec: 0.45, drive: 2.6, click: 0.18, clickF: 2200 },
    snare: { f0: 200, f1: 150, body: 0.4, band: 1600, q: 0.8, dec: 0.1, top: 0.3 },
    hat: { f: 8000, dec: 0.9 },
  };
  private stab: GainNode;
  private stabF: BiquadFilterNode;
  private answer: GainNode;
  private padBus: GainNode;
  private leadBus: GainNode;
  private rumble: GainNode;
  private bass: OscillatorNode;
  private bf: BiquadFilterNode;
  private bg: GainNode;
  private r = rng(Math.floor(Math.random() * 1e9));
  private roots = [45]; // A minor throughout: hypnotic, no chord changes
  /** The bass between the kicks: [step in the bar, semitones off the root, accent]. */
  private static bassline: [number, number, boolean][] = [
    [2, 0, false], [3, 12, true], [6, 0, false], [7, 0, false], [10, 0, false], [11, 12, true], [14, 7, false], [15, 0, false],
  ];

  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music) {
    super(ctx, noise, m);
    // Stabs go through a filter and their own dotted echo.
    this.stabF = ctx.createBiquadFilter();
    this.stabF.type = 'lowpass';
    this.stabF.Q.value = 3;
    this.stabF.frequency.value = 800;
    const echo = this.tempoEcho(3, 0.5, 1200);
    this.stab = ctx.createGain();
    this.stab.connect(this.stabF);
    // Chorus: two short delays swaying under slow LFOs, one each side, with the dry in the middle.
    const chorus = ctx.createGain();
    this.stabF.connect(chorus);
    chorus.connect(this.out);
    for (const [side, rate, base] of [[-0.8, 0.31, 0.014], [0.8, 0.47, 0.019]] as [number, number, number][]) {
      const d = ctx.createDelay(0.05);
      d.delayTime.value = base;
      const lfo = ctx.createOscillator();
      lfo.frequency.value = rate;
      const depth = ctx.createGain();
      depth.gain.value = 0.004;
      lfo.connect(depth).connect(d.delayTime);
      lfo.start();
      const pan = ctx.createStereoPanner();
      pan.pan.value = side;
      const g = ctx.createGain();
      g.gain.value = 0.8;
      this.stabF.connect(d).connect(g).connect(pan).connect(chorus);
      this.lfos.push(lfo);
    }
    chorus.connect(echo);
    // Reverb with motion: the send swells and ebbs on a slow cycle, and pans across.
    const vs = ctx.createGain();
    vs.gain.value = 0.5;
    const vlfo = ctx.createOscillator();
    vlfo.frequency.value = 0.07;
    const vdepth = ctx.createGain();
    vdepth.gain.value = 0.4;
    vlfo.connect(vdepth).connect(vs.gain);
    const vpan = ctx.createStereoPanner();
    const plfo = ctx.createOscillator();
    plfo.frequency.value = 0.11;
    plfo.connect(vpan.pan);
    chorus.connect(vs).connect(vpan).connect(this.verb);
    for (const o of [vlfo, plfo]) {
      o.start();
      this.lfos.push(o);
    }
    this.answer = this.bus(0.4, 0.3);
    this.padBus = this.bus(0.7, 0.1);
    this.leadBus = this.bus(0.3, 0);
    this.leadBus.connect(echo);
    // Rumble: the kick's low end smeared through the reverb, darkened.
    this.rumble = ctx.createGain();
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 160;
    const rv = ctx.createGain();
    rv.gain.value = 1.2;
    this.rumble.connect(lp).connect(rv).connect(this.verb);
    // The bass: one held saw through a lowpass, gated per note.
    this.bass = ctx.createOscillator();
    this.bass.type = 'sawtooth';
    this.bf = ctx.createBiquadFilter();
    this.bf.type = 'lowpass';
    this.bf.Q.value = 5;
    this.bf.frequency.value = 200;
    this.bg = ctx.createGain();
    this.bg.gain.value = 0;
    this.bass.connect(this.bf).connect(this.bg).connect(this.out);
    this.bass.start();
  }

  private lfos: OscillatorNode[] = [];

  stop(t: number) {
    this.bass.stop(t);
    for (const o of this.lfos) o.stop(t);
    super.stop(t);
  }

  /** E is major here (the G sharp), everything else from A minor. */
  private triad(root: number) {
    return root === 40 ? [0, 4, 7] : root === 41 ? [0, 4, 7] : [0, 3, 7];
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    const e = this.m.energy;
    const phrase = Math.floor(bar / 8) % 4;
    const inBar = bar % 8;
    const st = this.beat / 4;
    const sw = s16 % 2 ? st * 0.1 : 0;
    const brk = phrase === 3 && inBar < 4;
    const root = this.roots[0];
    const tri = this.triad(root);
    // Kick, and its rumble: low sine pulses on the sixteenths after it.
    if (!brk && s16 % 4 === 0) this.kick(t, 1.1);
    if (!brk && s16 % 4 !== 0) {
      this.note(t, root - 12, { wave: 'sine', a: 0.005, d: st * 0.8, vol: [0, 0.16, 0.12, 0.08][s16 % 4], dest: this.rumble });
    }
    // Bass: between the kicks, from the third bar; filter opening with the phrases.
    if (!brk && (bar >= 2 || phrase > 0)) {
      const ev = Loop.bassline.find((x) => x[0] === s16);
      if (ev) {
        const nn = root - 24 + ev[1];
        this.bass.frequency.setValueAtTime(midi(nn), t);
        const top = (ev[2] ? 900 : 500) + [0, 300, 600, 200][phrase] + e * 600 + this.m.open * 1500;
        const f = this.bf.frequency;
        f.cancelScheduledValues(t);
        f.setValueAtTime(top, t);
        f.setTargetAtTime(150, t + 0.005, 0.05);
        const g = this.bg.gain;
        g.cancelScheduledValues(t);
        g.setValueAtTime(0, t);
        g.linearRampToValueAtTime(ev[2] ? 0.16 : 0.12, t + 0.004);
        g.setTargetAtTime(0, t + st * 0.7, 0.015);
      }
    }
    // Pad: big and slow over the chords, from the top, swelling in the break.
    if (s16 === 0 && bar % 2 === 0) {
      let r = root + 12;
      while (r < 52) r += 12;
      this.chord(t, [r - 12, r, r + tri[1], r + tri[2]], { a: 1.8, hold: this.beat * 8 - 1.5, r: 2.5, vol: brk ? 0.05 : 0.03, cutoff: 350, sweep: 900 + e * 700, dest: this.padBus });
    }
    // Hats: open on the off-beat from the start; closed sixteenths and a shaker from bar 5; ride in the middle.
    if (s16 % 4 === 2) this.hat(t, true, phrase === 0 ? 0.08 : 0.1);
    if (!brk && (bar >= 4 || phrase > 0) && s16 % 4 !== 2) this.hat(t + sw, false, [0.05, 0.02, 0, 0.03][s16 % 4]);
    if (!brk && (bar >= 4 || phrase > 0)) this.noiseHit(t + sw, 'bandpass', 7000, 0.03, s16 % 2 ? 0.015 : 0.03, 1.5);
    if ((phrase === 1 || phrase === 2) && s16 % 2 === 0) this.noiseHit(t, 'bandpass', 5500, 0.12, s16 % 4 === 2 ? 0.045 : 0.03, 2.5);
    if (!brk && (phrase > 0 || inBar >= 4) && (s16 === 4 || s16 === 12)) this.clap(t, phrase === 0 ? 0.3 : 0.5);
    // The stab: one Am7 voicing, on a dotted (every third sixteenth) loop that turns against the bar.
    if (n % 3 === 0 && (phrase > 0 || inBar >= 2) && !(brk && n % 6)) {
      this.chord(t, [45, 52, 55, 60], { a: 0.003, hold: 0.03, r: 0.18, vol: 0.045, cutoff: 3000, dest: this.stab });
    }
    const cyc = 0.5 + 0.5 * Math.sin((n / (16 * 48)) * Math.PI * 2 - Math.PI / 2); // a sweep across 48 bars
    this.stabF.frequency.setTargetAtTime(300 + 2200 * cyc + e * 900 + this.m.open * 2000, t, 0.2);
    // The answer: a stab on the chord, late in the bar, from the second phrase.
    if (!brk && phrase > 0 && (s16 === 10 || (s16 === 13 && bar % 2))) {
      let r = root + 12;
      while (r < 57) r += 12;
      this.chord(t, [r, r + tri[1], r + tri[2], r + 12], { a: 0.004, hold: 0.05, r: 0.3, vol: 0.035, cutoff: 1800 + e * 1500, dest: this.answer });
    }
    // Toms rolling in the third phrase.
    if (phrase === 2 && [3, 7, 11, 14, 15].includes(s16)) {
      const f = [0, 0, 0, 140, 0, 0, 0, 120, 0, 0, 0, 105, 0, 0, 95, 85][s16];
      const c = this.ctx;
      const o = c.createOscillator();
      o.frequency.setValueAtTime(f * 1.6, t);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.05);
      const g = c.createGain();
      this.env(g.gain, t, 0.002, 0.2, 0.25);
      o.connect(g).connect(this.out);
      o.start(t);
      o.stop(t + 0.35);
      this.free(o, g);
    }
    // The pulse: one high note on a dotted rhythm through the echo, no melody; the peak's second half,
    // or whenever it's busy. It swells and fades over the four bars.
    if (!this.m.led && ((phrase === 2 && inBar >= 4) || (e > 0.7 && phrase !== 3))) {
      if (n % 3 === 1) {
        const k = Math.sin(((bar % 4) * 16 + s16) / 64 * Math.PI);
        this.note(t, 81, { wave: 'sine', a: 0.003, d: st * 0.9, vol: 0.012 + 0.03 * k, dest: this.leadBus });
      }
    }
    // Siren: a long high tone sliding slowly up through the peak.
    if (phrase === 2 && inBar === 0 && s16 === 0) {
      const c = this.ctx;
      const o = c.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(midi(81), t);
      o.frequency.linearRampToValueAtTime(midi(88), t + this.beat * 32);
      const f = c.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = 2500;
      f.Q.value = 2;
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.025, t + this.beat * 16);
      g.gain.linearRampToValueAtTime(0, t + this.beat * 32);
      o.connect(f).connect(g).connect(this.stab);
      o.start(t);
      o.stop(t + this.beat * 32 + 0.1);
      this.free(o, g);
    }
    // Snare roll back in from the break.
    if (phrase === 3 && inBar === 3 && s16 % (s16 >= 8 ? 1 : 2) === 0) this.snare(t, 0.08 + (s16 / 16) * 0.25);
    if (brk && s16 === 0 && bar % 2 === 0) this.wash(t, root, 2, { vol: 0.045 });
    if (this.r() < 0.02 && phrase > 0) this.noiseHit(t, 'bandpass', 900 + this.r() * 2000, 0.4, 0.03, 6); // metallic whispers
  }
}

// ---------------------------------------------------------------- the slide: breaks into acid

/**
 * The slide down into Kettle: breakbeat techno at 135, the bridge from Crown's loop to the Crucible's
 * acid. The break, dark and filtered; the wash on every chord, rising; Crown's rumble under it; and the
 * Crucible's own 303 line fading in and opening up the further down you go, so the acid is already
 * playing when you land.
 */
class Breaks extends Base {
  bpm = 135;
  protected kit: Kit = {
    kick: { f0: 190, f1: 50, drop: 0.06, dec: 0.3, drive: 3, click: 0.35, clickF: 3000 },
    snare: { f0: 250, f1: 180, body: 0.8, band: 2400, q: 0.8, dec: 0.18, top: 0.6 },
    hat: { f: 7500, dec: 1.2 },
  };
  private tb: TB303;
  private line: AcidStep[];
  private brkF: BiquadFilterNode;
  private drums: GainNode;
  private roots = [45, 41, 38, 40]; // A, F, D, E

  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music) {
    super(ctx, noise, m);
    this.line = acidLine(m.acidSeed);
    this.tb = new TB303(ctx, this.bus(0.1, 0.25), 2.5);
    this.tb.level.gain.value = 0;
    // The break runs through a filter that opens as you go.
    this.brkF = ctx.createBiquadFilter();
    this.brkF.type = 'lowpass';
    this.brkF.frequency.value = 1500;
    this.drums = ctx.createGain();
    this.drums.connect(this.brkF).connect(this.out);
  }

  stop(t: number) {
    this.tb.stop(t);
    super.stop(t);
  }

  protected kick(t: number, vol = 1) {
    // Kicks through the break filter too.
    const o = this.out;
    this.out = this.drums;
    super.kick(t, vol);
    this.out = o;
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    const alt = bar % 2 === 1;
    const st = this.beat / 4;
    const k = Math.min(1, n / (16 * 12)); // how far down: 0 → 1 over twelve bars
    // The break.
    if (s16 === 0 || s16 === 6 || (alt && s16 === 10)) this.kick(t, 1);
    if (s16 === 4 || s16 === 12 || (alt && s16 === 15)) this.snare(t, 0.45, this.drums);
    if ((s16 === 9 || s16 === 14) && !alt) this.snare(t, 0.12, this.drums);
    this.noiseHit(t, 'highpass', 7500, s16 === 14 ? 0.2 : 0.03, s16 % 2 ? 0.035 : 0.07, 0.7, this.drums);
    this.brkF.frequency.setTargetAtTime(1500 + k * 9000, t, 0.5);
    // Rumble and sub, as in Crown.
    const root = this.roots[Math.floor(bar / 2) % 4];
    if (s16 % 4 === 2) this.note(t, root - 12, { wave: 'sine', d: this.beat * 0.45, vol: 0.28 });
    // The wash, every two bars, opening as you go.
    if (s16 === 0 && bar % 2 === 0) this.wash(t, root, 2, { vol: 0.045, open: k });
    // The 303 comes in: fading up and opening.
    this.tb.level.gain.setTargetAtTime(Math.min(1, k * 1.5), t, 0.3);
    if (n >= 32) {
      const p = this.line[s16];
      const prev = this.line[(s16 + 15) % 16];
      this.tb.play(t, p, prev, st, 140 + k * 700 + this.m.open * 1500, 2.6);
    }
    // A riser over every four bars, bigger the further down.
    if (s16 === 0 && bar % 4 === 0) {
      const c = this.ctx;
      const d = this.beat * 16;
      const src = c.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = true;
      const f = c.createBiquadFilter();
      f.type = 'bandpass';
      f.Q.value = 1.5;
      f.frequency.setValueAtTime(400, t);
      f.frequency.exponentialRampToValueAtTime(5000 + k * 3000, t + d);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.03 + k * 0.05, t + d);
      g.gain.linearRampToValueAtTime(0, t + d + 0.02);
      src.connect(f).connect(g).connect(this.out);
      src.start(t);
      src.stop(t + d + 0.05);
      this.free(src, g);
    }
  }
}

