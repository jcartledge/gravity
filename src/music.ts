import type { Audio } from './audio';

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
  step(n: number, t: number): void;
  stop(t: number): void;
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

const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

const SUB_CURVE = (() => {
  const k = new Float32Array(256);
  for (let i = 0; i < 256; i++) { const x = (i / 255) * 2 - 1; k[i] = Math.tanh(x * 1.6); }
  return k;
})();

export class Music {
  private ctx: AudioContext;
  private mix: GainNode;
  private tone: BiquadFilterNode;
  private song: Song | null = null;
  private name: TrackName | null = null;
  private pending: TrackName | null = null;
  private n = 0;
  private next = 0;
  private timer = 0;
  /** 0..1: how much is going on. Songs add layers and open up as it rises. */
  energy = 0;
  /** 0..1: an extra filter push (the warp gate's pull). */
  open = 0;
  private noise: AudioBuffer;

  constructor(private audio: Audio) {
    const ctx = (this.ctx = audio.ctx!);
    this.mix = ctx.createGain();
    // Master tone for the music: wide open normally; closes for hits and while out of body.
    this.tone = ctx.createBiquadFilter();
    this.tone.type = 'lowpass';
    this.tone.frequency.value = 20000;
    this.tone.Q.value = 0.8;
    this.mix.connect(this.tone).connect(audio.music);
    this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.timer = window.setInterval(() => this.tick(), 25);
  }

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

  /** Muffle the music: `depth` 0..1, recovering over `time` seconds. */
  duck(depth: number, time: number) {
    const t = this.ctx.currentTime;
    const f = this.tone.frequency;
    f.cancelScheduledValues(t);
    f.setValueAtTime(Math.max(300, 20000 * (1 - depth) ** 3), t);
    f.setTargetAtTime(20000, t + 0.05, time / 3);
  }

  /** Held underwater (out of body after a death) until released. */
  under(on: boolean) {
    if (on === this.isUnder) return;
    this.isUnder = on;
    const t = this.ctx.currentTime;
    this.tone.frequency.cancelScheduledValues(t);
    // Deep under: only the low end gets through, with a little resonant hump on it, and a touch quieter.
    this.tone.frequency.setTargetAtTime(on ? 160 : 20000, t, on ? 0.12 : 0.4);
    this.tone.Q.cancelScheduledValues(t);
    this.tone.Q.setTargetAtTime(on ? 2.5 : 0.8, t, 0.15);
    this.mix.gain.cancelScheduledValues(t);
    this.mix.gain.setTargetAtTime(on ? 0.75 : 1, t, 0.3);
  }
  private isUnder = false;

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
      mire: () => new Glitch(this.ctx, this.noise, this),
      hollow: () => new Electro(this.ctx, this.noise, this),
      vane: () => new Goa(this.ctx, this.noise, this),
      crown: () => new Rave(this.ctx, this.noise, this),
      slide: () => new Hardcore(this.ctx, this.noise, this),
    };
    this.song = make[name]();
    this.song.out.connect(this.mix);
    this.song.out.gain.setValueAtTime(0, t);
    // Level trims, measured so each track sits near the same loudness.
    const trim: Record<TrackName, number> = { kettle: 1.5, crucible: 0.85, core: 1, warp: 0.6, halo: 1.1, mire: 1.8, hollow: 1.6, vane: 1.6, crown: 1.1, slide: 2 };
    // Into the warp the wash swells up; out of it the beat lands with the capture's boom.
    this.song.out.gain.linearRampToValueAtTime(trim[name], t + (name === 'warp' ? 0.6 : 0.03));
    this.n = 0;
    this.next = t;
  }

  private tick() {
    if (this.ctx.state !== 'running' || !this.song) return;
    const ahead = this.ctx.currentTime + 0.15;
    if (this.next < this.ctx.currentTime - 0.5) this.next = this.ctx.currentTime + 0.02; // after a stall, don't machine-gun to catch up
    while (this.next < ahead) {
      // Changes land on the bar (into the warp wash: on the next beat, it has no bar to wait for).
      if (this.pending && this.n % (this.pending === 'warp' ? 4 : 16) === 0) this.swap(this.next);
      this.song.step(this.n, this.next);
      this.next += 60 / this.song.bpm / 4;
      this.n++;
    }
  }

  /** Sends for songs. */
  get verb() { return this.audio.verb; }
  get echo() { return this.audio.echo; }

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

abstract class Base implements Song {
  abstract bpm: number;
  out: GainNode;
  constructor(protected ctx: AudioContext, protected noiseBuf: AudioBuffer, protected m: Music) {
    this.out = ctx.createGain();
  }
  abstract step(n: number, t: number): void;
  stop(t: number) {
    setTimeout(() => this.out.disconnect(), Math.max(0, (t - this.ctx.currentTime) * 1000));
  }

  protected get beat() { return 60 / this.bpm; }

  protected env(g: AudioParam, t: number, a: number, peak: number, d: number) {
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
      g.connect(s).connect(this.m.verb);
    }
    if (echo) {
      const s = this.ctx.createGain();
      s.gain.value = echo;
      g.connect(s).connect(this.m.echo);
    }
    return g;
  }

  protected kit: Kit = KIT_909;
  private driveCurve: Float32Array<ArrayBuffer> | null = null;

  /** Kick, from the track's kit: a falling oscillator with a click on top, driven (so phone speakers hear it). */
  protected kick(t: number, vol = 1) {
    const K = this.kit.kick;
    const c = this.ctx;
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
  }

  /** A chord of detuned saws through a lowpass that opens slowly: pads and stabs. */
  protected chord(t: number, notes: number[], o: { a: number; hold: number; r: number; vol: number; cutoff: number; sweep?: number; dest: AudioNode; wave?: OscillatorType }) {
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
      for (const det of [-8, 8]) {
        const osc = c.createOscillator();
        osc.type = o.wave ?? 'sawtooth';
        osc.frequency.value = midi(n);
        osc.detune.value = det + (Math.random() - 0.5) * 4;
        osc.connect(f);
        osc.start(t);
        osc.stop(end);
      }
    }
  }
}

// ---------------------------------------------------------------- The Crucible: acid techno

interface AcidStep { note: number; on: boolean; accent: boolean; slide: boolean }

/**
 * The Crucible (the anchors fight): acid techno at 135. Four to the floor, off-beat hats, a 303-style line (one held oscillator, so
 * slides glide) through a squelchy resonant filter that drifts open and shut over the phrases. Eight-bar
 * phrases cycle intro, groove, peak and breakdown; the line mutates every couple of phrases.
 */
class Acid extends Base {
  bpm: number;
  private pattern: AcidStep[] = [];
  private seed = Math.floor(Math.random() * 1e9);
  private osc: OscillatorNode;
  private vcf: BiquadFilterNode;
  private vca: GainNode;
  private stabBus: GainNode;

  /** The fight inside Kettle: faster, no let-up, the line wide open and dirtier. */
  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music, private hard = false) {
    super(ctx, noise, m);
    this.bpm = hard ? 141 : 135;
    // The core: a harder, more driven 909, shorter and punchier.
    if (hard) this.kit = { ...KIT_909, kick: { f0: 230, f1: 50, drop: 0.07, dec: 0.28, drive: 4, click: 0.35, clickF: 3000 } };
    this.makePattern();
    // The 303: a held saw → resonant lowpass → amp, gated per step.
    this.osc = ctx.createOscillator();
    this.osc.type = 'sawtooth';
    this.vcf = ctx.createBiquadFilter();
    this.vcf.type = 'lowpass';
    this.vcf.Q.value = 14;
    this.vca = ctx.createGain();
    this.vca.gain.value = 0;
    const drive = ctx.createWaveShaper();
    const k = new Float32Array(512);
    for (let i = 0; i < 512; i++) { const x = (i / 511) * 2 - 1; k[i] = Math.tanh(x * 2.5) * 0.8; }
    drive.curve = k;
    const acidBus = this.bus(0.08, 0.18);
    this.osc.connect(this.vcf).connect(this.vca).connect(drive).connect(acidBus);
    this.osc.start();
    this.stabBus = this.bus(0.35, 0.35);
  }

  private makePattern() {
    const r = rng(this.seed);
    // A minor, with the flat second and the octave for that acid lean.
    const scale = [0, 0, 0, 12, 3, 7, 10, 1, 5, -2, 12, 15];
    this.pattern = Array.from({ length: 16 }, (_, i) => ({
      note: 45 + scale[Math.floor(r() * scale.length)],
      on: i % 4 === 0 ? r() < 0.9 : r() < 0.68,
      accent: r() < 0.3,
      slide: r() < 0.22,
    }));
  }

  stop(t: number) {
    this.osc.stop(t);
    super.stop(t);
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    const phrase = Math.floor(bar / 8) % 4;
    const inBar = bar % 8;
    const e = Math.max(this.m.energy, this.hard ? 0.9 : 0);
    if (this.hard && s16 % 2 === 0) this.noiseHit(t, 'bandpass', 6000, 0.08, s16 % 4 === 2 ? 0.05 : 0.03, 3); // ride
    // Mutate the line every two phrases: a fresh seed for a few of its steps.
    if (n > 0 && n % 256 === 0) {
      const old = this.pattern;
      this.seed++;
      this.makePattern();
      this.pattern = this.pattern.map((p, i) => (i % 3 === bar % 3 ? p : old[i]));
    }
    const breakdown = phrase === 3 && e < 0.7;
    const kickOn = !(breakdown && inBar < 6);

    if (kickOn && s16 % 4 === 0) this.kick(t, this.hard ? 1.15 : 1);
    // Hats: off-beat opens, sixteenths with a swing of accents.
    if (s16 % 4 === 2) this.hat(t, phrase > 0 || e > 0.4, 0.16);
    else if (phrase > 0 || e > 0.3) this.hat(t, false, s16 % 2 ? 0.05 : 0.08);
    if ((phrase === 1 || phrase === 2 || e > 0.55) && (s16 === 4 || s16 === 12) && kickOn) this.clap(t, 0.32);
    // Building out of the breakdown: a roll that tightens into the drop.
    if (phrase === 3 && inBar >= 6 && s16 % (inBar === 7 && s16 >= 8 ? 1 : 2) === 0) this.clap(t, 0.08 + (s16 / 16) * 0.2);

    // The line.
    const p = this.pattern[s16];
    const prev = this.pattern[(s16 + 15) % 16];
    const sweep = 0.5 + 0.5 * Math.sin((n / (16 * 32)) * Math.PI * 2 - Math.PI / 2); // slow open/close over 32 bars
    const base = 180 + 1400 * sweep * (0.4 + 0.6 * Math.max(e, phrase === 2 ? 0.8 : 0.3)) + this.m.open * 2500;
    const st = this.beat / 4;
    const f = this.vcf.frequency;
    const a = this.vca.gain;
    if (p.on) {
      const hz = midi(p.note);
      if (prev.on && prev.slide) this.osc.frequency.linearRampToValueAtTime(hz, t + st * 0.6);
      else this.osc.frequency.setValueAtTime(hz, t);
      if (!(prev.on && prev.slide)) {
        a.cancelScheduledValues(t);
        a.setValueAtTime(0, t);
        a.linearRampToValueAtTime(p.accent ? 0.34 : 0.24, t + 0.003);
      }
      const peak = Math.min(9000, base * (p.accent ? 4.2 : 2.6));
      f.cancelScheduledValues(t);
      f.setValueAtTime(peak, t);
      f.exponentialRampToValueAtTime(Math.max(120, base), t + (p.accent ? 0.16 : 0.22));
      this.vcf.Q.setValueAtTime(p.accent ? 18 : 13, t);
      // Gate off at the end of the step unless it slides into the next.
      if (!p.slide) a.setTargetAtTime(0, t + st * 0.75, 0.012);
    }

    // Peak phrase (or busy moments): chord stabs on the off-beats, washed in echo.
    if ((phrase === 2 || e > 0.75) && (s16 === 6 || s16 === 14) && bar % 2 === 1) {
      this.chord(t, [57, 60, 64, 67], { a: 0.004, hold: 0.04, r: 0.25, vol: 0.06, cutoff: 2400, sweep: 900, dest: this.stabBus });
    }
    // Breakdown: a held minor-ninth pad under the line.
    // The wash: the breakdown's bed, and a quieter one under the peak.
    if (breakdown && s16 === 0 && inBar % 4 === 0) this.wash(t, inBar % 8 < 4 ? 57 : 53, 4, { vol: 0.05 });
    if (phrase === 2 && s16 === 0 && inBar % 4 === 0) this.wash(t, inBar % 8 < 4 ? 57 : 53, 4, { vol: 0.025, open: 0.5 });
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
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    // A chord per bar (warps are short): in at once, released long so each one washes into the next,
    // and the last into the arrival.
    const len = this.beat * 4;
    if (n % 16 === 0) {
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

// ---------------------------------------------------------------- Mire: braindance

/**
 * Mire (the minefield): braindance at 128. Tight, busy drum programming that stays on the grid (kick
 * and snare land where you expect, everything around them twitches: ghost snares, 32nd rolls, hats with
 * a velocity shape), a music-box melody that loops and mutates a note at a time, a sub, and the wash as
 * its harmony: four ninth chords, two bars each.
 */
class Glitch extends Base {
  protected kit: Kit = { kick: { f0: 320, f1: 52, drop: 0.035, dec: 0.16, drive: 5, click: 0.35, clickF: 6000 }, snare: { f0: 330, f1: 200, body: 0.4, band: 4200, q: 2.5, dec: 0.07, top: 0.3 }, hat: { f: 10500, dec: 0.6 } };
  bpm = 128;
  private r = rng(Math.floor(Math.random() * 1e9));
  private melody: (number | null)[] = [];
  private boxBus: GainNode;
  private roots = [45, 41, 38, 40]; // A, F, D, E

  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music) {
    super(ctx, noise, m);
    this.boxBus = this.bus(0.25, 0.35);
    const scale = [69, 72, 74, 76, 79, 81, 84];
    this.melody = Array.from({ length: 16 }, (_, i) => (i % 4 === 0 || this.r() < 0.4 ? scale[Math.floor(this.r() * scale.length)] : null));
  }

  private mutate() {
    const scale = [69, 72, 74, 76, 79, 81, 84];
    const i = Math.floor(this.r() * 16);
    this.melody[i] = this.r() < 0.25 && i % 4 ? null : scale[Math.floor(this.r() * scale.length)];
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    const e = this.m.energy;
    const r = this.r;
    const root = this.roots[Math.floor(bar / 2) % 4];
    if (s16 === 0 && bar % 2 === 0) this.mutate();
    const last = bar % 4 === 3;
    // Drums: a steady frame...
    if (s16 === 0 || s16 === 8 || (s16 === 11 && bar % 2) || (s16 === 3 && last)) this.kick(t, 0.8);
    if (s16 === 4 || s16 === 12) this.snare(t, 0.38);
    // ...and the twitch around it: ghost snares, a 32nd roll into the bar line, edits.
    if ([6, 10, 15].includes(s16) && r() < 0.35 + e * 0.3) this.snare(t, 0.07);
    if (last && s16 >= 13) for (let i = 0; i < 2; i++) this.snare(t + (i * this.beat) / 8, 0.05 + (s16 - 13) * 0.04);
    const vel = [0.09, 0.03, 0.05, 0.03][s16 % 4];
    this.noiseHit(t, 'highpass', 9500, 0.012, vel);
    if (e > 0.3 && r() < 0.12) for (let i = 1; i < 3; i++) this.noiseHit(t + (i * this.beat) / 8, 'highpass', 8000, 0.008, 0.05);
    if (r() < 0.06) this.noiseHit(t, 'bandpass', 2000 + r() * 3000, 0.03, 0.1, 8); // a zip
    // Music box: the melody, bell-ish, panned a touch by the echo.
    const nt = this.melody[s16];
    if (nt !== null && (bar % 8 >= 2 || e > 0.4)) this.bell(t, nt, 0.045, 0.5, s16 % 8 === 0 ? 1.41 : 3.5, this.boxBus);
    // Sub on the roots: the one and the and-of-two.
    if (s16 === 0) this.subHit(t, root - 12, this.beat * 1.3, 0.3);
    if (s16 === 6) this.subHit(t, root - 12, this.beat * 0.6, 0.22);
    if (s16 === 14 && bar % 2) this.subHit(t, root - 5, this.beat * 0.4, 0.2);
    // The wash, always: this track's harmony.
    if (s16 === 0 && bar % 2 === 0) this.wash(t, root, 2, { vol: 0.04, open: e });
  }
}

// ---------------------------------------------------------------- Hollow: Drexciyan electro

/**
 * The hollow inside Mire: Detroit electro at 128, deep-water style. 808 boom kick on a broken pattern,
 * hand claps on two and four, sixteenth hats that shuffle, a portamento square bass that squelches,
 * cold minor arps into a long murky echo, and sonar pings from far off.
 */
class Electro extends Base {
  protected kit: Kit = { kick: { f0: 120, f1: 46, drop: 0.06, dec: 0.7, drive: 1.2, click: 0.15, clickF: 3000 }, snare: { f0: 200, f1: 150, body: 0.6, band: 1800, q: 0.8, dec: 0.12, top: 0.3 }, hat: { f: 9000, dec: 0.8 } };
  bpm = 128;
  private r = rng(Math.floor(Math.random() * 1e9));
  private deep: GainNode;
  private arpBus: GainNode;
  private bass: OscillatorNode;
  private bf: BiquadFilterNode;
  private bg: GainNode;
  private kicks: boolean[] = [];
  private line: (number | null)[] = [];

  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music) {
    super(ctx, noise, m);
    this.deep = this.tempoEcho(3, 0.55, 700);
    const s = ctx.createGain();
    s.gain.value = 0.5;
    this.deep.connect(s).connect(m.verb);
    this.arpBus = this.bus(0.3, 0);
    this.arpBus.connect(this.deep);
    // One held square for the bass so it glides note to note.
    this.bass = ctx.createOscillator();
    this.bass.type = 'square';
    this.bf = ctx.createBiquadFilter();
    this.bf.type = 'lowpass';
    this.bf.Q.value = 9;
    this.bf.frequency.value = 300;
    this.bg = ctx.createGain();
    this.bg.gain.value = 0;
    this.bass.connect(this.bf).connect(this.bg).connect(this.out);
    this.bass.start();
    this.roll();
  }

  stop(t: number) {
    this.bass.stop(t);
    super.stop(t);
  }

  private roll() {
    const r = this.r;
    // Electro kick: one, the "and" of two, three-and-a-half... a few fixed shapes, one picked.
    const shapes = [[0, 6, 10], [0, 3, 10, 11], [0, 7, 10], [0, 6, 9, 14]];
    const k = shapes[Math.floor(r() * shapes.length)];
    this.kicks = Array.from({ length: 16 }, (_, i) => k.includes(i));
    const scale = [45, 48, 50, 52, 55, 57]; // A minor-ish, low
    this.line = Array.from({ length: 16 }, (_, i) => (i === 0 || r() < 0.45 ? scale[Math.floor(r() * scale.length)] : null));
    this.line[0] = 45;
  }

  /** 808 kick: long sine boom with a short pitch drop. */
  private boom(t: number, vol: number) {
    const c = this.ctx;
    const o = c.createOscillator();
    o.frequency.setValueAtTime(120, t);
    o.frequency.exponentialRampToValueAtTime(46, t + 0.06);
    const g = c.createGain();
    this.env(g.gain, t, 0.002, vol, 0.7);
    o.connect(g).connect(this.out);
    o.start(t);
    o.stop(t + 0.8);
    this.noiseHit(t, 'highpass', 3000, 0.008, 0.15 * vol);
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    const e = this.m.energy;
    if (n > 0 && n % 256 === 0) this.roll();
    if (this.kicks[s16]) this.boom(t, 0.85);
    if (s16 === 4 || s16 === 12) this.clap(t, 0.3);
    if (e > 0.5 && s16 === 15 && bar % 2) this.clap(t, 0.15);
    // Hats: every sixteenth, accents on the off-beat, a little swing.
    const sw = s16 % 2 ? this.beat * 0.04 : 0;
    this.noiseHit(t + sw, 'highpass', 9000, s16 % 4 === 2 ? 0.05 : 0.02, s16 % 4 === 2 ? 0.07 : 0.035);
    // Bass: glide on, gate per step.
    const nn = this.line[s16];
    const bf = this.bf.frequency;
    const g = this.bg.gain;
    if (nn !== null) {
      this.bass.frequency.setTargetAtTime(midi(nn), t, 0.025);
      const top = 500 + 900 * (0.5 + 0.5 * Math.sin(bar * 0.35)) + e * 900;
      bf.cancelScheduledValues(t);
      bf.setValueAtTime(top, t);
      bf.setTargetAtTime(220, t + 0.01, 0.07);
      g.cancelScheduledValues(t);
      g.setTargetAtTime(0.11, t, 0.004);
      g.setTargetAtTime(0.0, t + this.beat / 4 * 0.8, 0.02);
    }
    // Arps: cold minor triad up the octave, into the deep echo, every other bar.
    if (bar % 2 === 1 && s16 % 2 === 0) {
      const tri = bar % 8 < 4 ? [69, 72, 76, 81] : [65, 69, 72, 77];
      this.note(t, tri[(s16 / 2) % 4], { wave: 'square', d: 0.09, vol: 0.03, cutoff: 1800, q: 3, fenv: 2, dest: this.arpBus });
    }
    // Sonar: a lone high ping, far away.
    if (s16 === 0 && bar % 4 === 2) this.note(t, 93, { wave: 'sine', a: 0.002, d: 1.2, vol: 0.025, dest: this.deep });
    // The wash, deep under it: the last four of every sixteen bars, or every four once it's busy.
    if (s16 === 0 && bar % 4 === 0 && (bar % 16 === 12 || e > 0.5)) this.wash(t, bar % 8 < 4 ? 57 : 53, 4, { vol: 0.035 });
  }
}

// ---------------------------------------------------------------- Kettle: UK bleep

/**
 * Kettle: Sheffield bleep and bass at 122. A spare 808 kick, a sub that drops an octave and shakes the
 * room, pure sine bleeps in short call-and-answer figures, rimshots and a tambourine, lots of space.
 */
class Bleep extends Base {
  protected kit: Kit = { kick: { f0: 140, f1: 44, drop: 0.07, dec: 0.5, drive: 1.4, click: 0.12, clickF: 2000 }, snare: { f0: 220, f1: 170, body: 0.5, band: 1700, q: 1.5, dec: 0.08, top: 0.2 }, hat: { f: 9500, dec: 0.7 } };
  bpm = 122;
  private r = rng(Math.floor(Math.random() * 1e9));
  private bleepBus: GainNode;
  private figs: number[][] = [];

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
    const roots = [33, 33, 31, 36];
    const root = roots[Math.floor(bar / 2) % 4];
    if (s16 === 0) this.subHit(t, root, this.beat * 1.2);
    if (s16 === 6) this.subHit(t, root, this.beat * 0.4);
    if (s16 === 10 && bar % 2) this.subHit(t, root + 7, this.beat * 0.4);
    // The wash, in the back half of every sixteen bars.
    if (s16 === 0 && bar % 16 >= 8 && bar % 2 === 0) this.wash(t, root, 2, { vol: 0.04 });
    // Bleeps: the call on odd bars, the answer on even, eighth notes; thicker as it gets busy.
    if (s16 % 2 === 0 && (bar % 4 !== 3 || e > 0.5)) {
      const f = this.figs[bar % 2][s16 / 2];
      if (f) this.bleep(t, f, 0.07);
    }
    if (e > 0.6 && s16 % 2 === 1 && this.r() < 0.25) this.bleep(t, 96, 0.03);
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
    if (drop && (s16 === 4 || s16 === 12) && phrase > 0) this.clap(t, 0.22);
    // The arp: on through everything, its filter breathing over sixteen bars.
    const riff = this.riffs[Math.floor(bar / 4) % 2];
    const nt = this.scale[riff[s16 % 8]] + (s16 >= 8 && bar % 2 ? 12 : 0);
    const sweep = 600 + 2600 * (0.5 + 0.5 * Math.sin((n / 256) * Math.PI * 2)) * (0.5 + e * 0.5);
    this.note(t, nt, { wave: 'square', d: 0.1, vol: 0.05, cutoff: sweep, q: 6, dest: this.arpBus });
    // The wash in the breakdown phrase.
    if (phrase === 3 && s16 === 0 && bar % 4 === 0) this.wash(t, 45, 4, { vol: 0.045, ninth: false });
    // Riser into each phrase.
    if (bar % 8 === 6 && s16 === 0) this.noiseHit(t, 'bandpass', 800, this.beat * 8, 0.06, 3);
  }
}

// ---------------------------------------------------------------- Crown: hard rave

/**
 * Crown (the giant): hard rave at 145. A driven kick, claps, open hats, rolling sixteenth bass, a crash on every phrase, and a hoover riff: a stack of
 * detuned saws swooping up into each note.
 */
class Rave extends Base {
  protected kit: Kit = { kick: { f0: 260, f1: 50, drop: 0.07, dec: 0.36, drive: 6, click: 0.3, clickF: 1800 }, snare: { f0: 240, f1: 160, body: 0.7, band: 2600, q: 0.6, dec: 0.14, top: 0.5 }, hat: { f: 7500, dec: 1 } };
  bpm = 140;
  private leadBus: GainNode;
  // Two-bar riff, eighth notes (null rests): A minor with a sting of the flat second.
  private riff: (number | null)[] = [57, null, 57, 60, null, 57, 58, null, 57, null, 64, 62, null, 60, 58, 55];

  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music) {
    super(ctx, noise, m);
    this.leadBus = this.bus(0.3, 0.25);
  }

  private hoover(t: number, n: number, d: number, vol: number) {
    const c = this.ctx;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 2400;
    const g = c.createGain();
    this.env(g.gain, t, 0.01, vol, d);
    f.connect(g).connect(this.leadBus);
    for (const det of [-25, -8, 8, 25]) {
      const o = c.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(midi(n - 5), t);
      o.frequency.exponentialRampToValueAtTime(midi(n), t + 0.06);
      o.detune.value = det;
      o.connect(f);
      o.start(t);
      o.stop(t + d + 0.1);
    }
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    const e = this.m.energy;
    const phrase = Math.floor(bar / 8) % 4;
    const inBar = bar % 8;
    // The break is short (two bars), and only when it's quiet; then a snare roll slams back in.
    const brk = phrase === 3 && inBar < 2 && e < 0.6;
    const roll = phrase === 3 && inBar === 3;
    if (!brk && s16 % 4 === 0) this.kick(t, 1.2);
    if (!brk && !roll && (s16 === 4 || s16 === 12)) { this.clap(t, 0.35); this.snare(t, 0.25); }
    if (roll && s16 % (s16 >= 8 ? 1 : 2) === 0) this.snare(t, 0.12 + (s16 / 16) * 0.3);
    if (s16 % 4 === 2) this.hat(t, true, 0.12);
    else if (!brk) this.hat(t, false, s16 % 2 ? 0.04 : 0.07);
    // Crash at the top of every phrase.
    if (s16 === 0 && inBar === 0) this.noiseHit(t, 'highpass', 5000, 1.2, 0.12);
    // Bass: rolling sixteenths off the kick (the 'and' and 'a' of each beat), driven, following the riff's root.
    const root = bar % 4 === 3 ? 31 : bar % 4 === 2 ? 29 : 33;
    if (!brk && s16 % 4 !== 0) this.note(t, root + (s16 % 4 === 3 ? 12 : 0), { wave: 'sawtooth', d: this.beat * 0.2, vol: 0.12, cutoff: 500 + e * 600 + this.m.open * 1000, fenv: 3, q: 4 });
    if (!brk && s16 % 4 === 2) this.note(t, root, { wave: 'sine', d: this.beat * 0.4, vol: 0.3 }); // off-beat sub
    // Riff on the eighths (a two-bar loop), from the start; in the break it's held long and sparse.
    if (s16 % 2 === 0) {
      const i = ((bar % 2) * 8 + s16 / 2) % 16;
      const nt = this.riff[i];
      if (nt !== null && (!brk || i % 4 === 0)) this.hoover(t, nt, brk ? this.beat * 1.5 : this.beat * 0.4, brk ? 0.05 : 0.065);
      // An octave up doubling it in the second half of each phrase, when it's busy.
      if (nt !== null && !brk && inBar >= 4 && e > 0.35) this.hoover(t, nt + 12, this.beat * 0.3, 0.03);
    }
    if (brk && s16 === 0 && bar % 2 === 0) this.wash(t, 57, 2, { vol: 0.05 });
  }
}

// ---------------------------------------------------------------- the slide: breakbeat hardcore

/**
 * The slide home: breakbeat hardcore at 155. A chopped break, piano-ish stabs (FM, fast decay) on a
 * classic minor progression, and a sub on the off-beats.
 */
class Hardcore extends Base {
  protected kit: Kit = { kick: { f0: 200, f1: 52, drop: 0.06, dec: 0.26, drive: 4, click: 0.45, clickF: 3000 }, snare: { f0: 280, f1: 200, body: 0.9, band: 3000, q: 0.8, dec: 0.2, top: 0.9 }, hat: { f: 7000, dec: 1.4 } };
  bpm = 155;
  private stabBus: GainNode;
  private prog = [[57, 60, 64, 69], [53, 57, 60, 65], [55, 59, 62, 67], [52, 55, 59, 64]];

  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music) {
    super(ctx, noise, m);
    this.stabBus = this.bus(0.3, 0.2);
  }

  step(n: number, t: number) {
    const s16 = n % 16;
    const bar = Math.floor(n / 16);
    const alt = bar % 2 === 1;
    if (s16 === 0 || s16 === 6 || (alt && s16 === 10)) this.kick(t, 1);
    if (s16 === 4 || s16 === 12 || (alt && s16 === 15)) this.snare(t, 0.5);
    if ((s16 === 9 || s16 === 14) && !alt) this.snare(t, 0.15);
    this.hat(t, s16 === 14, s16 % 2 ? 0.04 : 0.08);
    const ch = this.prog[Math.floor(bar / 2) % 4];
    if ([0, 3, 6, 10].includes(s16) && (bar % 4 !== 3 || s16 < 8)) {
      for (const nt of ch) this.bell(t, nt + 12, 0.035, 0.35, 1, this.stabBus);
    }
    if (s16 % 4 === 2) this.note(t, ch[0] - 24, { wave: 'sine', d: this.beat * 0.45, vol: 0.3 });
    if (s16 === 0 && bar % 8 === 6) this.wash(t, ch[0], 2, { vol: 0.035, open: 0.5 });
  }
}
