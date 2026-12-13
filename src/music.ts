import type { Audio } from './audio';

/**
 * Music: a step sequencer running a little ahead of the audio clock, and songs made of synth voices.
 * Each song is a recipe (tempo, patterns, instruments) that the game can steer: `energy` (how much is going
 * on) and `open` (a filter push, e.g. lining up a warp gate). Songs change on the bar: the old one fades out
 * as the new one comes in on a downbeat.
 */

export type TrackName = 'kettle' | 'warp';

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

  /** Ask for a track; it comes in on the next bar. */
  play(name: TrackName) {
    if (name === this.name && !this.pending) return;
    if (name === this.pending) return;
    this.pending = name;
    if (!this.song) this.swap(this.ctx.currentTime + 0.05);
  }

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
    this.tone.frequency.setTargetAtTime(on ? 450 : 20000, t, on ? 0.15 : 0.4);
  }
  private isUnder = false;

  private swap(t: number) {
    const name = this.pending!;
    this.pending = null;
    if (this.song) {
      const old = this.song;
      old.out.gain.setTargetAtTime(0, t, 0.5);
      old.stop(t + 3);
    }
    this.name = name;
    this.song = name === 'kettle' ? new Acid(this.ctx, this.noise, this) : new Drift(this.ctx, this.noise, this);
    this.song.out.connect(this.mix);
    this.song.out.gain.setValueAtTime(0, t);
    this.song.out.gain.linearRampToValueAtTime(1, t + (name === 'warp' ? 2.5 : 0.05));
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

  /** 909-ish kick: a falling sine with a click on top (and a little drive, so phone speakers hear it). */
  protected kick(t: number, vol = 1) {
    const c = this.ctx;
    const o = c.createOscillator();
    o.frequency.setValueAtTime(190, t);
    o.frequency.exponentialRampToValueAtTime(48, t + 0.09);
    const g = c.createGain();
    this.env(g.gain, t, 0.001, 0.9 * vol, 0.32);
    const drive = c.createWaveShaper();
    const k = new Float32Array(256);
    for (let i = 0; i < 256; i++) { const x = (i / 255) * 2 - 1; k[i] = Math.tanh(x * 2.2); }
    drive.curve = k;
    o.connect(drive).connect(g).connect(this.out);
    o.start(t);
    o.stop(t + 0.4);
    this.noiseHit(t, 'highpass', 2500, 0.012, 0.25 * vol);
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

  protected hat(t: number, open: boolean, vol: number) {
    this.noiseHit(t, 'highpass', open ? 7000 : 8500, open ? 0.22 : 0.035, vol);
    this.noiseHit(t, 'bandpass', 10000, open ? 0.15 : 0.02, vol * 0.5, 2);
  }

  protected clap(t: number, vol: number, dest: AudioNode = this.out) {
    for (let i = 0; i < 3; i++) this.noiseHit(t + i * 0.011, 'bandpass', 1300, i === 2 ? 0.16 : 0.012, vol, 1.4, dest);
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

// ---------------------------------------------------------------- Kettle: acid techno

interface AcidStep { note: number; on: boolean; accent: boolean; slide: boolean }

/**
 * Kettle: acid techno at 135. Four to the floor, off-beat hats, a 303-style line (one held oscillator, so
 * slides glide) through a squelchy resonant filter that drifts open and shut over the phrases. Eight-bar
 * phrases cycle intro, groove, peak and breakdown; the line mutates every couple of phrases.
 */
class Acid extends Base {
  bpm = 135;
  private pattern: AcidStep[] = [];
  private seed = Math.floor(Math.random() * 1e9);
  private osc: OscillatorNode;
  private vcf: BiquadFilterNode;
  private vca: GainNode;
  private stabBus: GainNode;
  private padBus: GainNode;

  constructor(ctx: AudioContext, noise: AudioBuffer, m: Music) {
    super(ctx, noise, m);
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
    this.padBus = this.bus(0.5, 0.2);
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
    const e = this.m.energy;
    // Mutate the line every two phrases: a fresh seed for a few of its steps.
    if (n > 0 && n % 256 === 0) {
      const old = this.pattern;
      this.seed++;
      this.makePattern();
      this.pattern = this.pattern.map((p, i) => (i % 3 === bar % 3 ? p : old[i]));
    }
    const breakdown = phrase === 3 && e < 0.7;
    const kickOn = !(breakdown && inBar < 6);

    if (kickOn && s16 % 4 === 0) this.kick(t);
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
    if (breakdown && s16 === 0 && inBar % 4 === 0) {
      const chords = [[57, 60, 64, 67, 71], [53, 57, 60, 64, 67]];
      this.chord(t, chords[(inBar / 4) % 2], { a: 1.2, hold: this.beat * 16 - 1.6, r: 1.6, vol: 0.035, cutoff: 600, sweep: 1800, dest: this.padBus });
    }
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
    const len = this.beat * 8; // a chord per two bars
    if (n % 32 === 0) {
      const ch = this.chords[(n / 32) % this.chords.length];
      const sweep = 900 + 700 * Math.sin(bar * 0.4) + this.m.open * 2000;
      this.chord(t, ch, { a: 1.6, hold: len - 1.2, r: 2.4, vol: 0.075, cutoff: 350, sweep, dest: this.padBus });
      // Sub on the root, two octaves down.
      const c = this.ctx;
      const o = c.createOscillator();
      o.frequency.value = midi(ch[0] - 24);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(0.12, t + 1);
      g.gain.setValueAtTime(0.12, t + len - 0.5);
      g.gain.exponentialRampToValueAtTime(0.0001, t + len + 1);
      o.connect(g).connect(this.out);
      o.start(t);
      o.stop(t + len + 1.1);
    }
    // Hats: a quiet tick on the off-beats, joining as it goes.
    if (s16 % 4 === 2 && bar % 8 >= 2) this.hat(t, false, 0.035);
    // Bleeps: now and then, a note from the chord, high up, into the echo.
    if (s16 % 2 === 0 && this.r() < 0.09) {
      const ch = this.chords[Math.floor(n / 32) % this.chords.length];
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
