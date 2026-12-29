import { Bakery, type Recipe } from './bake';
import { MOBILE } from './config';

/**
 * Sound: everything is synthesised live (Web Audio), nothing is loaded. Two channels, effects and music,
 * each with its own level and on/off (kept between visits), into a shared reverb and a limiter.
 *
 * Effects are short, chunky shapes: square and noise, pitch drops, a bit-crusher for grit, a sub thump
 * under anything big. Each call takes `pan` (-1..1) and `gain` (0..1, distance) from the game.
 */

export interface Pos {
  pan?: number;
  gain?: number;
  /** 0 close .. 1 far: distant sounds lose their top end, like through air. */
  far?: number;
  /** Where it happened, in the world: the sound follows it as you move (see Audio.place). */
  src?: { x: number; y: number; z: number };
  /** Level scale for `src` (as passed to the game's placement). */
  k?: number;
}

/** One playing voice tied to a world point: its pan, level and air filter, re-aimed every frame. */
interface Placed {
  src: { x: number; y: number; z: number };
  k: number;
  pan: StereoPannerNode;
  lvl: GainNode;
  air: BiquadFilterNode | null;
  until: number;
}

/**
 * One effect's nodes that feed the shared mix, unplugged when its last source ends. Finished nodes left
 * plugged in go on costing the audio thread until the garbage collector finds them, which can be a long
 * time: the sound gets heavier by the minute until it breaks up.
 */
interface Effect { name: string; sources: number; nodes: AudioNode[]; ins: GainNode[] }

/** Most of one effect ringing at once: past this, the oldest is faded out to make room. */
const SAME = 6;

/** How long a voice keeps following its point: longer than any one-shot effect rings. */
const PLACED_LIFE = 4;

/** Sounds steered from the frame loop (the engine, the gate's pull, placed voices) move at most this often (s): every other frame at 60 fps. */
const STEER_GAP = 0.025;

const airFreq = (far: number) => 600 + 16000 * (1 - far) ** 2.5;

/** Where each steered param is headed, and from where, so its current value can be worked out. */
const steering = new WeakMap<AudioParam, { from: number; to: number; t0: number; tc: number }>();

/**
 * Glide a long-lived param toward `to` (time constant `tc`), from code that runs every frame. Each call
 * is an automation event handed to the audio thread, and the engine, the gate's pull and every placed
 * voice add up to dozens a frame: real work on a phone's audio thread. So a change too small to hear is
 * skipped, and the list is cleared each time (older engines never trimmed it), picking up from where the
 * glide has got to, worked out here since a param's own value isn't reliable mid-automation everywhere.
 * Only for params nothing else automates.
 */
export function steer(p: AudioParam, to: number, t: number, tc: number) {
  let s = steering.get(p);
  if (s && Math.abs(to - s.to) <= Math.max(1e-4, Math.abs(s.to) * 0.004)) return;
  const from = s ? s.to + (s.from - s.to) * Math.exp(-Math.max(0, t - s.t0) / s.tc) : p.value;
  p.cancelScheduledValues(0);
  p.setValueAtTime(from, t);
  p.setTargetAtTime(to, t, tc);
  // One record per param, updated in place: nothing new for the collector each frame.
  if (!s) steering.set(p, (s = { from, to, t0: t, tc }));
  else { s.from = from; s.to = to; s.t0 = t; s.tc = tc; }
}

type Wave = OscillatorType;

const KEY = 'gravity.audio';

/** Switching sound off or on: a low-pass travels between these (Hz) over this long (s). */
const SWEEP_BOTTOM = 150;
const SWEEP_TIME = 0.45;

/**
 * A low-pass sweep over a set of paths, for switching sound off and on: going off, the filter closes
 * down and the sound fades as it gets there; coming on, it's back at once and the filter opens up.
 * Each stage() is one filter and gain in a path; set() moves them all together.
 */
class Sweep {
  private filters: BiquadFilterNode[] = [];
  private gains: GainNode[] = [];
  constructor(private ctx: AudioContext, private on: boolean) {}

  private get top() {
    return this.ctx.sampleRate / 2;
  }

  /** A new filter-and-gain stage: connect into `input`, out of `output`. */
  stage() {
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = 2; // a little resonance, so the sweep sings
    f.frequency.value = this.on ? this.top : SWEEP_BOTTOM;
    const g = this.ctx.createGain();
    g.gain.value = this.on ? 1 : 0;
    f.connect(g);
    this.filters.push(f);
    this.gains.push(g);
    return { input: f, output: g };
  }

  set(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    const t = this.ctx.currentTime;
    for (const f of this.filters) {
      // Pick up from wherever a sweep in progress has got to.
      const now = f.frequency.value;
      f.frequency.cancelScheduledValues(t).setValueAtTime(now, t);
      f.frequency.exponentialRampToValueAtTime(on ? this.top : SWEEP_BOTTOM, t + SWEEP_TIME);
    }
    for (const g of this.gains) {
      const now = g.gain.value;
      g.gain.cancelScheduledValues(t).setValueAtTime(now, t);
      if (on) g.gain.setTargetAtTime(1, t, 0.04);
      else g.gain.setTargetAtTime(0, t + SWEEP_TIME * 0.5, SWEEP_TIME * 0.15);
    }
  }
}

export class Audio {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  /** Low-pass sweeps for switching sound off and on: everything (mute), the effects, the music. */
  private muteSweep!: Sweep;
  private sfxSweep!: Sweep;
  private musicSweep!: Sweep;
  sfx!: GainNode;
  music!: GainNode;
  /** Effects' sends into the shared reverb, echo and room (gated with the effects level). */
  verb!: GainNode;
  echo!: GainNode;
  room!: GainNode;
  /** Ping-pong delay for the ring gates. */
  private gateDelay!: GainNode;
  /** Music's sends into the same reverb and echo (gated with the music level). */
  musicVerb!: GainNode;
  musicEcho!: GainNode;
  private noiseBuf!: AudioBuffer;
  private crushCurves = new Map<number, Float32Array<ArrayBuffer>>();
  /** Sources playing now (effects only). */
  voices = 0;
  /** Effects still ringing, oldest first. */
  private ringing: Effect[] = [];
  private bakery!: Bakery;
  private last = new Map<string, number>();
  /** Fires once the context is running (after the first tap). */
  onStart: (() => void) | null = null;

  settings = { sfxOn: true, musicOn: true, sfxVol: 0.8, musicVol: 0.6, muted: false };

  constructor() {
    try {
      Object.assign(this.settings, JSON.parse(localStorage.getItem(KEY) ?? '{}'));
    } catch { /* first visit */ }
    // iOS: play through the ringer (silent) switch, like a game should. Set before any sound is made.
    const nav = navigator as Navigator & { audioSession?: { type: string } };
    try {
      if (nav.audioSession) nav.audioSession.type = 'playback';
    } catch { /* not allowed here */ }
    // Browsers only allow sound after a gesture: start (or resume) on the first one.
    const go = () => {
      this.start();
      this.unmute();
    };
    for (const ev of ['pointerdown', 'touchend', 'keydown', 'click']) addEventListener(ev, go, { capture: true });
    document.addEventListener('visibilitychange', () => {
      if (!this.ctx) return;
      if (document.hidden) {
        void this.ctx.suspend();
        this.silence?.pause();
      } else {
        void this.ctx.resume();
        this.unmute();
      }
    });
  }

  /** Paused: the effects (and radio) go quiet; the music carries on (the game muffles it). */
  private held = false;
  private easing = false;
  hold(on: boolean) {
    this.held = on;
    // Fade with the pause ease rather than snapping.
    this.easing = true;
    this.apply();
    this.easing = false;
  }

  private start() {
    if (this.ctx) {
      if (this.ctx.state !== 'running' && !document.hidden) void this.ctx.resume();
      return;
    }
    // Phones get a bigger output buffer: a few ms more latency, but room to ride out a busy or hot CPU
    // without the sound breaking up.
    const ctx = (this.ctx = new AudioContext({ latencyHint: MOBILE ? 'balanced' : 'interactive' }));
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -6;
    limiter.knee.value = 4;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.2;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    // Mix bus: gentle compression over everything (music and effects together), so the kick pumps the
    // whole mix a little and it all sits as one; then the limiter catches the peaks.
    const bus = ctx.createDynamicsCompressor();
    bus.threshold.value = -16;
    bus.knee.value = 8;
    bus.ratio.value = 2.5;
    bus.attack.value = 0.015;
    bus.release.value = 0.3;
    const busGain = ctx.createGain();
    busGain.gain.value = 1.3;
    // Mute, last before the speakers.
    this.muteSweep = new Sweep(ctx, !this.settings.muted);
    this.sfxSweep = new Sweep(ctx, this.settings.sfxOn);
    this.musicSweep = new Sweep(ctx, this.settings.musicOn);
    const mute = this.muteSweep.stage();
    this.master.connect(bus).connect(busGain).connect(limiter).connect(mute.input);
    mute.output.connect(ctx.destination);
    // Master tone: take the fizz off the top so square waves and noise sit back a little.
    const air = ctx.createBiquadFilter();
    air.type = 'lowpass';
    air.frequency.value = 12000;
    air.Q.value = 0.5;
    const warm = ctx.createBiquadFilter();
    warm.type = 'lowshelf';
    warm.frequency.value = 160;
    warm.gain.value = 2;
    air.connect(warm).connect(this.master);
    this.sfx = ctx.createGain();
    this.music = ctx.createGain();
    // Effects glue: a touch of saturation and a slow, gentle compressor over everything, so separate
    // sounds pump and blend as one mix instead of popping out on their own.
    const sat = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const x = (i / 1023) * 2 - 1;
      curve[i] = Math.tanh(x * 1.6) / Math.tanh(1.6);
    }
    sat.curve = curve;
    sat.oversample = '2x';
    const glue = ctx.createDynamicsCompressor();
    glue.threshold.value = -20;
    glue.knee.value = 10;
    glue.ratio.value = 3;
    glue.attack.value = 0.012;
    glue.release.value = 0.25;
    const makeup = ctx.createGain();
    makeup.gain.value = 1.5;
    // Each side's on/off sweep: on its dry path here, and on its sends (below).
    const sfxStage = this.sfxSweep.stage();
    const musicStage = this.musicSweep.stage();
    this.sfx.connect(sfxStage.input);
    sfxStage.output.connect(sat).connect(glue).connect(makeup).connect(air);
    this.music.connect(musicStage.input);
    musicStage.output.connect(air);

    // Reverb: a generated tail (decaying stereo noise), darkened.
    const verb = ctx.createConvolver();
    const len = Math.floor(ctx.sampleRate * 2.4);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
    }
    verb.buffer = ir;
    const dark = ctx.createBiquadFilter();
    dark.type = 'lowpass';
    dark.frequency.value = 5000;
    const verbIn = ctx.createGain();
    verbIn.connect(verb).connect(dark).connect(this.master);
    // Room: a short, bright space every effect sits in a little, so they share one place.
    const room = ctx.createConvolver();
    const rl = Math.floor(ctx.sampleRate * 0.7);
    const rir = ctx.createBuffer(2, rl, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = rir.getChannelData(c);
      for (let i = 0; i < rl; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.12));
    }
    room.buffer = rir;
    const roomIn = ctx.createGain();
    roomIn.gain.value = 0.5;
    roomIn.connect(room).connect(this.master);
    // Echo: dotted-eighth-ish, filtered feedback.
    const delay = ctx.createDelay(2);
    delay.delayTime.value = 0.33;
    const fb = ctx.createGain();
    fb.gain.value = 0.38;
    const tone = ctx.createBiquadFilter();
    tone.type = 'bandpass';
    tone.frequency.value = 1400;
    tone.Q.value = 0.6;
    const echoIn = ctx.createGain();
    echoIn.connect(delay).connect(tone).connect(fb).connect(delay);
    tone.connect(this.master);
    // Gate delay: a ping-pong for the warp's ring gates, dotted eighths at the warp track's 96 bpm,
    // each repeat darker and wider than the last. Into the effects bus, so it mutes with them.
    {
      const step = (60 / 96) * 0.75;
      const l = ctx.createDelay(1), r = ctx.createDelay(1);
      l.delayTime.value = step;
      r.delayTime.value = step;
      const dark = ctx.createBiquadFilter();
      dark.type = 'lowpass';
      dark.frequency.value = 3200;
      const fbk = ctx.createGain();
      fbk.gain.value = 0.55;
      const merge = ctx.createChannelMerger(2);
      this.gateDelay = ctx.createGain();
      this.gateDelay.connect(l);
      l.connect(r);
      r.connect(dark).connect(fbk).connect(l);
      l.connect(merge, 0, 0);
      r.connect(merge, 0, 1);
      const wet = ctx.createGain();
      wet.gain.value = 0.8;
      merge.connect(wet).connect(this.sfx);
    }
    // The sends, gated with their side's level: effects into all three, music into reverb and echo. So
    // turning either off silences its tails too (the shared returns sit after the faders otherwise).
    const send = (to: AudioNode, sweep: Sweep) => {
      const g = ctx.createGain();
      const st = sweep.stage();
      g.connect(st.input);
      st.output.connect(to);
      return g;
    };
    this.verb = send(verbIn, this.sfxSweep);
    this.room = send(roomIn, this.sfxSweep);
    this.echo = send(echoIn, this.sfxSweep);
    this.musicVerb = send(verbIn, this.musicSweep);
    this.musicEcho = send(echoIn, this.musicSweep);

    this.noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const nd = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    this.bakery = new Bakery(ctx.sampleRate);
    this.apply();
    this.onStart?.();
  }

  /**
   * Safari puts Web Audio on the ringer's channel, so the silent switch mutes it. A media element playing
   * moves the whole page onto the playback channel: loop a moment of silence for as long as the page is open.
   */
  private silence: HTMLAudioElement | null = null;
  private unmute() {
    if (!this.silence) {
      const n = 4000;
      const buf = new ArrayBuffer(44 + n * 2);
      const v = new DataView(buf);
      const str = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
      str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
      str(36, 'data'); v.setUint32(40, n * 2, true);
      const a = (this.silence = document.createElement('audio'));
      a.src = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
      a.loop = true;
      a.setAttribute('playsinline', '');
      a.setAttribute('x-webkit-airplay', 'deny');
      a.preload = 'auto';
    }
    if (this.silence.paused && !document.hidden) void this.silence.play().catch(() => {});
  }

  /** Push the settings to the mix, and save them. */
  apply() {
    try {
      localStorage.setItem(KEY, JSON.stringify(this.settings));
    } catch { /* private mode, or a sandboxed frame */ }
    if (!this.ctx) return;
    const s = this.settings;
    const t = this.ctx.currentTime;
    // The faders follow the levels and the pause; switching a side (or everything) off or on sweeps.
    const fxOn = !this.held;
    const fade = this.easing ? 0.15 : 0.03;
    this.sfx.gain.setTargetAtTime(fxOn ? s.sfxVol : 0, t, fade);
    this.music.gain.setTargetAtTime(s.musicVol * 0.8, t, 0.08);
    // The sends only switch on and off (the volume sliders never scaled the tails; keep that balance).
    for (const g of [this.verb, this.room, this.echo]) g.gain.setTargetAtTime(fxOn ? 1 : 0, t, fade);
    this.sfxSweep.set(s.sfxOn);
    this.musicSweep.set(s.musicOn);
    this.muteSweep.set(!s.muted);
  }

  /** Mute everything (M): the low-pass closes and the sound fades out; unmuting opens it back up. */
  toggleMute() {
    this.settings.muted = !this.settings.muted;
    this.apply();
  }

  get running() {
    return !!this.ctx && this.ctx.state === 'running';
  }

  // ---------------------------------------------------------------- building blocks

  /**
   * Bit-crusher curve: amplitude in `steps` levels, spaced on a square-root scale so loud hits are coarse
   * and gritty while quiet tails still have levels to fall through (plain linear steps gate them to silence).
   */
  private crush(steps: number) {
    let c = this.crushCurves.get(steps);
    if (!c) {
      c = new Float32Array(1024);
      for (let i = 0; i < 1024; i++) {
        const x = (i / 1023) * 2 - 1;
        const q = Math.round(Math.sqrt(Math.abs(x)) * steps) / steps;
        c[i] = Math.sign(x) * q * q;
      }
      this.crushCurves.set(steps, c);
    }
    return c;
  }

  /** Rate-limit a sound by name. */
  private ok(name: string, gap: number, prio = 0) {
    if (!this.running || !this.settings.sfxOn) return false;
    // Busy: drop the small stuff first, the big booms last.
    if (this.voices > 28 + prio * 12) return false;
    const now = this.ctx!.currentTime;
    if (now - (this.last.get(name) ?? -1) < gap) return false;
    this.last.set(name, now);
    this.effect = { name, sources: 0, nodes: [], ins: [] };
    const same = this.ringing.filter((e) => e.name === name);
    if (same.length >= SAME) {
      this.ringing.splice(this.ringing.indexOf(same[0]), 1);
      for (const g of same[0].ins) g.gain.setTargetAtTime(0, now, 0.03);
    }
    this.ringing.push(this.effect);
    return true;
  }

  /** The effect being built: every sound method starts one by asking ok(). */
  private effect: Effect = { name: '', sources: 0, nodes: [], ins: [] };

  /** Output chain for one voice: gain envelope → [crush] → pan → sfx (+ sends). */
  /** Where a world point sits for the listener now (set by the game); placed voices follow it. */
  place: ((src: { x: number; y: number; z: number }, k: number) => Pos) | null = null;
  private placed: Placed[] = [];
  private followed = 0;

  /** Every frame: re-aim the voices still ringing at the points they came from, as the ship moves. */
  follow() {
    const ctx = this.ctx;
    if (!ctx || !this.place || this.placed.length === 0) return;
    const now = ctx.currentTime;
    if (now - this.followed < STEER_GAP) return;
    this.followed = now;
    let j = 0;
    for (const v of this.placed) {
      if (now > v.until) continue;
      const p = this.place(v.src, v.k);
      // Smoothed a touch, so a frame hitch doesn't click.
      steer(v.pan.pan, Math.max(-1, Math.min(1, p.pan ?? 0)), now, 0.04);
      steer(v.lvl.gain, p.gain ?? 1, now, 0.04);
      if (v.air) steer(v.air.frequency, airFreq(p.far ?? 0), now, 0.05);
      this.placed[j++] = v;
    }
    this.placed.length = j;
  }

  private out(p: Pos, opts: { crush?: number; verb?: number; echo?: number } = {}) {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    this.effect.ins.push(g);
    let node: AudioNode = g;
    if (opts.crush) node = node.connect(this.crusher(ctx, opts.crush));
    let air: BiquadFilterNode | null = null;
    // A placed sound always gets the filter: you might fly away from it while it rings.
    if ((p.far && p.far > 0.02) || p.src) {
      air = ctx.createBiquadFilter();
      air.type = 'lowpass';
      air.frequency.value = airFreq(p.far ?? 0);
      node = node.connect(air);
    }
    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-1, Math.min(1, p.pan ?? 0));
    node.connect(pan);
    const lvl = ctx.createGain();
    lvl.gain.value = p.gain ?? 1;
    pan.connect(lvl).connect(this.sfx);
    if (p.src && this.place) this.placed.push({ src: p.src, k: p.k ?? 1, pan, lvl, air, until: ctx.currentTime + PLACED_LIFE });
    const r = ctx.createGain();
    r.gain.value = 0.3;
    lvl.connect(r).connect(this.room);
    this.effect.nodes.push(lvl, r);
    if (opts.verb) {
      const s = ctx.createGain();
      s.gain.value = opts.verb;
      lvl.connect(s).connect(this.verb);
      this.effect.nodes.push(s);
    }
    if (opts.echo) {
      const s = ctx.createGain();
      s.gain.value = opts.echo;
      lvl.connect(s).connect(this.echo);
      this.effect.nodes.push(s);
    }
    return g;
  }

  private crusher(ctx: BaseAudioContext, steps: number) {
    const ws = ctx.createWaveShaper();
    ws.curve = this.crush(steps);
    return ws;
  }

  /**
   * An effect that plays often: its recipe is rendered ahead (see bake.ts) and played from a buffer, `takes` of
   * them so it varies. `key` names the sound, so anything the recipe depends on must be in it; what changes from
   * hit to hit goes in `rate` (pitch and speed together) or `p`. Call after ok(). Recipes build only on `d.context`.
   */
  private baked(key: string, p: Pos, o: { takes?: number; rate?: number; crush?: () => number; verb?: number; echo?: number }, recipe: Recipe) {
    const ctx = this.ctx!;
    const whole: Recipe = (d) => {
      if (!o.crush) return recipe(d);
      const g = d.context.createGain();
      g.connect(this.crusher(d.context, o.crush())).connect(d);
      recipe(g);
    };
    const out = this.out(p, o.verb || o.echo ? { verb: o.verb, echo: o.echo } : {});
    const buf = this.bakery.take(key, o.takes ?? 3, whole);
    if (!buf) return whole(out);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = o.rate ?? 1;
    src.connect(out);
    src.start();
    this.track(src);
  }

  private track(src: AudioScheduledSourceNode, end?: number) {
    if (end !== undefined) src.stop(end);
    if (src.context !== this.ctx) return; // being baked
    this.voices++;
    const fx = this.effect;
    fx.sources++;
    src.onended = () => {
      this.voices--;
      if (--fx.sources > 0) return;
      for (const n of fx.nodes) n.disconnect();
      this.ringing = this.ringing.filter((e) => e !== fx);
      this.placed = this.placed.filter((v) => !fx.nodes.includes(v.lvl));
    };
  }

  /**
   * Pluck: quick attack, then an exponential fall to -40 dB over `dur` (so the tail is actually heard),
   * and a short fade to silence so it doesn't click.
   */
  private env(g: AudioParam, t: number, a: number, dur: number, vol: number, hold = 0) {
    g.setValueAtTime(0.0001, t);
    g.exponentialRampToValueAtTime(vol, t + a);
    if (hold) g.setValueAtTime(vol, t + a + hold);
    g.exponentialRampToValueAtTime(vol * 0.01, t + a + hold + dur);
    g.linearRampToValueAtTime(0, t + a + hold + dur + 0.03);
  }

  /** An oscillator with a pitch sweep and a plucked (attack, exponential decay) envelope. */
  private tone(dest: AudioNode, o: { wave: Wave; f0: number; f1?: number; t?: number; dur: number; vol: number; attack?: number; sweep?: number; detune?: number; hold?: number }) {
    const ctx = dest.context;
    const t = o.t ?? ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = o.wave;
    osc.frequency.setValueAtTime(o.f0, t);
    if (o.f1) osc.frequency.exponentialRampToValueAtTime(Math.max(1, o.f1), t + (o.sweep ?? o.dur));
    if (o.detune) osc.detune.value = o.detune;
    const env = ctx.createGain();
    const a = o.attack ?? 0.002;
    this.env(env.gain, t, a, o.dur, o.vol, o.hold);
    osc.connect(env).connect(dest);
    osc.start(t);
    this.track(osc, t + a + (o.hold ?? 0) + o.dur + 0.06);
    return osc;
  }

  /** Filtered noise with a cutoff sweep. */
  private noise(dest: AudioNode, o: { type: BiquadFilterType; f0: number; f1?: number; sweep?: number; q?: number; t?: number; dur: number; vol: number; attack?: number; hold?: number }) {
    const ctx = dest.context;
    const t = o.t ?? ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = o.type;
    f.frequency.setValueAtTime(o.f0, t);
    if (o.f1) f.frequency.exponentialRampToValueAtTime(o.f1, t + (o.sweep ?? (o.hold ?? 0) + o.dur));
    f.Q.value = o.q ?? 0.8;
    const env = ctx.createGain();
    const a = o.attack ?? 0.002;
    this.env(env.gain, t, a, o.dur, o.vol, o.hold);
    src.connect(f).connect(env).connect(dest);
    src.start(t, Math.random() * 0.5);
    this.track(src, t + a + (o.hold ?? 0) + o.dur + 0.06);
  }

  /** Two-operator FM ping: metallic, glassy. */
  private fm(dest: AudioNode, o: { f: number; ratio: number; index: number; dur: number; vol: number; t?: number }) {
    const ctx = dest.context;
    const t = o.t ?? ctx.currentTime;
    const car = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const mg = ctx.createGain();
    car.frequency.value = o.f;
    mod.frequency.value = o.f * o.ratio;
    mg.gain.setValueAtTime(o.f * o.index, t);
    mg.gain.exponentialRampToValueAtTime(1, t + o.dur);
    mod.connect(mg).connect(car.frequency);
    const env = ctx.createGain();
    this.env(env.gain, t, 0.002, o.dur, o.vol);
    car.connect(env).connect(dest);
    car.start(t);
    mod.start(t);
    this.track(car, t + o.dur + 0.06);
    mod.stop(t + o.dur + 0.06);
  }

  // ---------------------------------------------------------------- effects

  /** Your guns. The newest weapon type colours the sound. */
  shot(mod: string | null, p: Pos = {}) {
    // A small pitched pew: a falling square through a lowpass, short and quiet. The weapon sets the register.
    if (!this.ok('shot', 0.075)) return;
    const pew = (d: AudioNode, f0: number, f1: number, vol: number, wave: Wave = 'square', dur = 0.055) => {
      const f = this.ctx!.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = 2400;
      f.connect(d);
      this.tone(f, { wave, f0, f1, sweep: dur * 0.8, dur, vol });
    };
    if (mod === 'spread') {
      // A wide pair, one each side, a hair apart in pitch.
      for (const side of [-0.5, 0.5]) pew(this.out({ pan: side, gain: p.gain }), side < 0 ? 620 : 660, 230, 0.022);
      return;
    }
    const d = this.out(p);
    if (mod === 'pierce') pew(d, 1050, 520, 0.022, 'triangle', 0.05); // thin and high
    else if (mod === 'blast') pew(d, 330, 90, 0.045, 'square', 0.08); // low and fat
    else pew(d, 700, 240, 0.028);
  }

  // ---------------------------------------------------------------- engine

  private engAt = 0;
  private eng: { gain: GainNode; oscs: OscillatorNode[]; filter: BiquadFilterNode; hiss: GainNode; hissF: BiquadFilterNode } | null = null;

  private buildEngine() {
    const ctx = this.ctx!;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 300;
    filter.Q.value = 0.7;
    // A hum: two slightly detuned tones that beat against each other, and a soft triangle an octave up.
    const oscs = [0, 1, 2].map((i) => {
      const o = ctx.createOscillator();
      o.type = i === 2 ? 'triangle' : 'sawtooth';
      o.frequency.value = 110;
      o.detune.value = [-9, 9, 0][i];
      const g = ctx.createGain();
      g.gain.value = [0.6, 0.6, 0.35][i];
      o.connect(g).connect(filter);
      o.start();
      return o;
    });
    // Air rushing past: a band of noise that brightens with speed.
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const hissF = ctx.createBiquadFilter();
    hissF.type = 'bandpass';
    hissF.frequency.value = 800;
    hissF.Q.value = 0.7;
    const hiss = ctx.createGain();
    hiss.gain.value = 0.25;
    src.connect(hissF).connect(hiss).connect(gain);
    src.start();
    filter.connect(gain);
    gain.connect(this.sfx);
    this.eng = { gain, oscs, filter, hiss, hissF };
  }

  /**
   * The ship's engine, set every frame: `level` 0 (silent) .. 1, `speed` 0..1+ (pitch and brightness),
   * `push` -1..1 (climbing opens the filter, diving closes it).
   */
  engine(level: number, speed: number, push: number) {
    if (!this.running) return;
    speed = Math.min(speed, 1.1); // a fast rail shouldn't wind it up into a whine
    if (!this.eng) this.buildEngine();
    const e = this.eng!;
    const t = this.ctx!.currentTime;
    if (t - this.engAt < STEER_GAP) return;
    this.engAt = t;
    steer(e.gain.gain, level * 0.04, t, 0.12);
    const f = 110 + speed * 45;
    steer(e.oscs[0].frequency, f, t, 0.2);
    steer(e.oscs[1].frequency, f, t, 0.2);
    steer(e.oscs[2].frequency, f * 2, t, 0.2);
    steer(e.filter.frequency, 500 + speed * 600 + Math.max(0, push) * 700, t, 0.1);
    steer(e.hissF.frequency, 500 + speed * 1500, t, 0.2);
    steer(e.hiss.gain, 0.1 + speed * 0.25, t, 0.2);
  }

  /** Homing missile away: a rising chirp. */
  missile(p: Pos = {}) {
    // A soft breathy whoosh (a rising sine read as a water drip).
    if (!this.ok('missile', 0.12)) return;
    const d = this.out(p);
    this.noise(d, { type: 'bandpass', f0: 700, f1: 1400, q: 1.2, attack: 0.02, dur: 0.12, vol: 0.04 });
  }

  /** A shot landing on something that doesn't die yet. */
  tick(p: Pos = {}) {
    if (!this.ok('tick', 0.05)) return;
    this.baked('tick', p, { crush: () => 6 }, (d) => {
      this.noise(d, { type: 'highpass', f0: 3000, dur: 0.025, vol: 0.12 });
      this.tone(d, { wave: 'square', f0: 900, f1: 600, dur: 0.02, vol: 0.04 });
    });
  }

  /**
   * Your shot biting into the boss: a punchy metal crunch, unlike the soft ping of armour. `loss` 0..1 is how
   * much of the part is gone: the pitch climbs with it, so you can hear it giving. `core` rings as well.
   */
  bossHit(loss: number, core: boolean, p: Pos = {}) {
    if (!this.ok('bosshit', 0.065, 1)) return;
    // Baked at eight steps of the climb; the rate covers what's between them.
    const step = Math.round(loss * 8);
    const rate = Math.pow(2, (loss - step / 8) * 1.3) * (0.96 + Math.random() * 0.08);
    this.baked(`bosshit ${step} ${core}`, p, { crush: () => 7, verb: 0.12, rate, takes: 2 }, (d) => {
      const f = 190 * Math.pow(2, (step / 8) * 1.3);
      this.noise(d, { type: 'bandpass', f0: 2600, f1: 900, q: 1, dur: 0.06, vol: 0.3 });
      this.tone(d, { wave: 'square', f0: f * 1.6, f1: f, sweep: 0.03, dur: 0.08, vol: 0.13 });
      this.tone(d, { wave: 'sine', f0: 150, f1: 60, dur: 0.08, vol: 0.35 });
      if (core) this.fm(d, { f: f * 4, ratio: 1.41, index: 2, dur: 0.16, vol: 0.06 });
    });
  }

  /** One of the core's lens rings knocked out: a crack and a falling clang, lower each time. */
  lensCrack(n: number, p: Pos = {}) {
    if (!this.ok('lens', 0.05, 2)) return;
    const d = this.out(p, { crush: 9, verb: 0.4 });
    const f = 620 * Math.pow(2, -n * 0.25);
    this.noise(d, { type: 'highpass', f0: 4500, f1: 1200, dur: 0.2, vol: 0.3 });
    this.fm(d, { f, ratio: 2.76, index: 3, dur: 0.5, vol: 0.14 });
    this.tone(d, { wave: 'sine', f0: 130, f1: 40, dur: 0.25, vol: 0.45 });
  }

  /** The core staggered: its charge collapses, a power-down slide under a heavy bang. */
  stagger(p: Pos = {}) {
    if (!this.ok('stagger', 0.3, 2)) return;
    const d = this.out(p, { crush: 9, verb: 0.5 });
    this.noise(d, { type: 'lowpass', f0: 4000, f1: 120, dur: 0.7, vol: 0.45 });
    this.tone(d, { wave: 'sine', f0: 110, f1: 30, dur: 0.8, vol: 0.7 });
    for (const det of [-12, 12]) this.tone(d, { wave: 'sawtooth', f0: 1400, f1: 55, sweep: 0.9, dur: 1, vol: 0.1, detune: det });
  }

  /** The lance has locked: two hard pips. It's stopped following you, so move. */
  lanceLock() {
    if (!this.ok('lock', 0.2, 2)) return;
    const d = this.out({}, { verb: 0.15 });
    const t = this.ctx!.currentTime;
    for (const k of [0, 1]) this.tone(d, { wave: 'square', f0: 1320, t: t + k * 0.09, dur: 0.05, hold: 0.02, vol: 0.11 });
  }

  /** Something blown up. `size` 0..1 (small enemy .. big structure); `combo` pitches quick chains up. */
  kill(size: number, combo: number, p: Pos = {}) {
    if (!this.ok('kill', 0.03, 1)) return;
    // Each one a little different: pitch, length, grit, and one of a few extra layers.
    const rnd = (a: number, b: number) => a + Math.random() * (b - a);
    // Chains climb a semitone a kill, from low down: baked every four, and the rate covers what's between them.
    const semis = Math.min(combo, 12);
    const zone = Math.round(semis / 4) * 4;
    const rate = Math.pow(2, (semis - zone) / 12) * rnd(0.96, 1.04);
    this.baked(`kill ${size} ${zone}`, p, { crush: () => Math.round(rnd(6, 10)), verb: 0.15 + size * 0.25, rate, takes: 4 }, (d) => {
      const pv = rnd(0.82, 1.18);
      const lv = rnd(0.8, 1.25);
      const step = Math.pow(2, zone / 12) * pv;
      const dur = (0.8 + size * 1.2) * lv;
      const hold = (0.06 + size * 0.12) * rnd(0.6, 1.5);
      this.noise(d, { type: 'lowpass', f0: (1800 - size * 900) * step, f1: 80, dur, hold, vol: 0.35 + size * 0.2 });
      this.noise(d, { type: 'bandpass', f0: 400 * step, f1: 90, q: rnd(1.2, 3.5), dur: dur * 0.6, hold, vol: 0.18 });
      this.tone(d, { wave: 'square', f0: (150 - size * 80) * step, f1: 28, dur: dur * 0.7, sweep: dur, hold, vol: 0.09 });
      this.tone(d, { wave: 'sine', f0: (90 - size * 30) * rnd(0.9, 1.1), f1: 26, dur: dur * 0.9, sweep: dur, hold, vol: 0.25 + size * 0.5 });
      // The rumble that rolls on after the bang.
      this.noise(d, { type: 'lowpass', f0: 380 * rnd(0.8, 1.2), f1: 90, q: 0.5, attack: 0.08, dur: dur * 1.6, vol: 0.16 + size * 0.14 });
      const t = d.context.currentTime;
      const extra = Math.random();
      if (extra < 0.3) {
        // Crackle: a scatter of small pops as it breaks up.
        const n = 3 + Math.floor(Math.random() * 4);
        for (let i = 0; i < n; i++) this.noise(d, { type: 'bandpass', f0: rnd(1200, 3500), q: 3, t: t + rnd(0.05, 0.4) * lv, dur: 0.03, vol: rnd(0.04, 0.08) });
      } else if (extra < 0.55) {
        // A second thump, a beat behind: something inside going too.
        this.tone(d, { wave: 'sine', f0: 70 * pv, f1: 30, t: t + rnd(0.08, 0.18), dur: dur * 0.5, vol: 0.18 + size * 0.2 });
        this.noise(d, { type: 'lowpass', f0: 900 * pv, f1: 100, t: t + rnd(0.08, 0.18), dur: dur * 0.4, vol: 0.12 });
      } else if (extra < 0.75) {
        // Metal: a short clang of debris.
        this.fm(d, { f: rnd(140, 260), ratio: rnd(1.3, 2.9), index: 3, dur: 0.4 * lv, vol: 0.035 });
      }
    });
  }

  /**
   * A rock blown up in a tunnel: really muffled, a dull thud as if through a thick wall. Everything goes through
   * a steep lowpass, so there's no crack or fizz, just the thump and a bit of rumble rolling on.
   */
  rockBoom(size: number, p: Pos = {}) {
    if (!this.ok('rock', 0.05, 1)) return;
    // Sizes are rounded to a few, so there are only so many to bake.
    size = Math.round(size * 10) / 10;
    this.baked(`rock ${size}`, p, { verb: 0.12 }, (out) => {
      // Two in a row: 24 dB an octave.
      const lp = [0, 1].map(() => {
        const f = out.context.createBiquadFilter();
        f.type = 'lowpass';
        f.frequency.value = 340 - size * 100;
        f.Q.value = 0.6;
        return f;
      });
      lp[0].connect(lp[1]).connect(out);
      const pv = 0.85 + Math.random() * 0.3;
      this.noise(lp[0], { type: 'lowpass', f0: 500 * pv, f1: 70, attack: 0.012, hold: 0.05, dur: 0.5 + size * 0.5, vol: 0.6 });
      this.tone(lp[0], { wave: 'triangle', f0: 150 * pv, f1: 45, sweep: 0.18, attack: 0.008, dur: 0.35, vol: 0.38 });
      this.tone(lp[0], { wave: 'sine', f0: 85 * pv, f1: 32, attack: 0.008, dur: 0.6 + size * 0.4, vol: 0.45 });
    });
  }

  /** A key (or anything that big) going up: long boom, then a chord stab that hangs in the reverb. */
  bigBoom(p: Pos = {}, chord: number[] = [220, 261.6, 329.6]) {
    if (!this.ok('bigboom', 0.2, 2)) return;
    const pv = 0.88 + Math.random() * 0.24;
    const lv = 0.85 + Math.random() * 0.35;
    const d = this.out(p, { crush: 9 + Math.round(Math.random() * 2), verb: 0.5 });
    this.noise(d, { type: 'lowpass', f0: 3500 * pv, f1: 90, dur: 1.6 * lv, vol: 0.55 });
    this.tone(d, { wave: 'sine', f0: 90 * pv, f1: 25, dur: 1.4 * lv, vol: 0.8 });
    this.tone(d, { wave: 'square', f0: 180 * pv, f1: 30, dur: 0.6 * lv, vol: 0.12 });
    const s = this.out({ pan: p.pan, gain: p.gain }, { verb: 0.7, echo: 0.3 });
    const t = this.ctx!.currentTime + 0.12;
    for (const f of chord) {
      this.tone(s, { wave: 'sawtooth', f0: f, t, dur: 1.6, vol: 0.05, attack: 0.01, detune: 7 });
      this.tone(s, { wave: 'sawtooth', f0: f, t, dur: 1.6, vol: 0.05, attack: 0.01, detune: -7 });
    }
  }

  /** Shots off a shield: a glassy ping. `k` 1 for a bomb. */
  shield(k: number, p: Pos = {}) {
    if (!this.ok('shield', k >= 1 ? 0.05 : 0.09)) return;
    if (k >= 1) {
      const d = this.out(p, { verb: 0.35, echo: 0.15 });
      // Bomb on the dome: a deep, ringing thoom.
      this.fm(d, { f: 196, ratio: 3.5, index: 2.5, dur: 1.2, vol: 0.14 });
      this.fm(d, { f: 293.7, ratio: 2.76, index: 1.5, dur: 0.9, vol: 0.06 });
      this.tone(d, { wave: 'sine', f0: 120, f1: 45, dur: 0.6, vol: 0.4 });
      this.noise(d, { type: 'bandpass', f0: 3000, f1: 800, q: 4, dur: 0.5, vol: 0.06 });
      return;
    }
    // Shots: a soft bell, picked from a pentatonic set so a stream of hits plays a little shimmer.
    const notes = [880, 987.8, 1174.7, 1318.5, 1568];
    const f = notes[Math.floor(Math.random() * notes.length)];
    this.baked(`shield ${f}`, p, { verb: 0.35, takes: 1 }, (d) => {
      this.fm(d, { f, ratio: 3.5, index: 1.1, dur: 0.35, vol: 0.022 });
      this.noise(d, { type: 'bandpass', f0: f * 3, q: 6, dur: 0.06, vol: 0.02 });
    });
  }

  /** A shield gone: falling glass. */
  shatter(p: Pos = {}) {
    if (!this.ok('shatter', 0.2, 1)) return;
    const d = this.out(p, { verb: 0.5 });
    this.noise(d, { type: 'highpass', f0: 4000, f1: 1500, dur: 0.6, vol: 0.2 });
    const t = this.ctx!.currentTime;
    for (let i = 0; i < 7; i++) this.fm(d, { f: 3200 - i * 330 + Math.random() * 200, ratio: 1.41, index: 1.5, dur: 0.25, vol: 0.06, t: t + i * 0.045 });
  }

  /** Enemy fire: soft falling tone (orbs warble lower). */
  enemyShot(orb: boolean, p: Pos = {}) {
    if (!this.ok(orb ? 'orb' : 'eshot', orb ? 0.15 : 0.06)) return;
    if (orb) {
      this.baked('orb', p, { crush: () => 6, verb: 0.1, takes: 1 }, (d) => {
        const o = this.tone(d, { wave: 'triangle', f0: 420, f1: 260, dur: 0.3, vol: 0.2 });
        const lfo = d.context.createOscillator();
        const lg = d.context.createGain();
        lfo.frequency.value = 22;
        lg.gain.value = 40;
        lfo.connect(lg).connect(o.frequency);
        lfo.start();
        lfo.stop(d.context.currentTime + 0.4);
      });
    } else {
      // A chunky zap, falling: square with a sine under it and a click on the front, a little varied.
      this.baked('eshot', p, { crush: () => 6, verb: 0.1, rate: 0.92 + Math.random() * 0.16 }, (d) => {
        this.tone(d, { wave: 'square', f0: 820, f1: 240, dur: 0.11, vol: 0.07 });
        this.tone(d, { wave: 'sine', f0: 410, f1: 120, dur: 0.12, vol: 0.12 });
        this.noise(d, { type: 'highpass', f0: 3000, dur: 0.015, vol: 0.08 });
      });
    }
  }

  /** An orb bursting into its ring. */
  orbBurst(p: Pos = {}) {
    if (!this.ok('burst', 0.08)) return;
    this.baked('burst', p, { crush: () => 7, verb: 0.2 }, (d) => {
      this.noise(d, { type: 'bandpass', f0: 2400, f1: 600, q: 3, dur: 0.18, vol: 0.25 });
      this.fm(d, { f: 900, ratio: 2.7, index: 3, dur: 0.25, vol: 0.06 });
    });
  }

  /** Bomb away: a falling whistle. */
  /**
   * Bomb away, falling for `T` seconds: a heavy clunk off the rack, then the whistle down. A pair of
   * detuned sines falling and beating against each other, getting louder as it comes in, a rush of air
   * under them and a low growl building, all cut off by the impact.
   */
  bombDrop(T = 0.8, p: Pos = {}) {
    if (!this.ok('bombdrop', 0.1)) return;
    T = Math.max(0.3, Math.min(2, T));
    const d = this.out(p, { echo: 0.12, verb: 0.15 });
    // Release: a clunk.
    this.tone(d, { wave: 'square', f0: 140, f1: 60, dur: 0.07, vol: 0.12 });
    this.noise(d, { type: 'bandpass', f0: 1800, q: 4, dur: 0.04, vol: 0.12 });
    // The whistle: swelling as it falls, ends at the impact.
    const end = 0.04;
    this.tone(d, { wave: 'sine', f0: 2200, f1: 520, sweep: T, attack: T, dur: end, vol: 0.11 });
    this.tone(d, { wave: 'sine', f0: 2200 * 1.03, f1: 520 * 1.03, sweep: T, attack: T, dur: end, vol: 0.08 });
    this.tone(d, { wave: 'triangle', f0: 1100, f1: 260, sweep: T, attack: T, dur: end, vol: 0.05 });
    // Air and growl, coming in.
    this.noise(d, { type: 'bandpass', f0: 1200, f1: 3000, q: 1.5, attack: T, dur: end, vol: 0.1 });
    this.tone(d, { wave: 'sawtooth', f0: 55, f1: 80, sweep: T, attack: T, dur: end, vol: 0.06 });
  }

  bombBoom(p: Pos = {}) {
    if (!this.ok('bomb', 0.05, 1)) return;
    this.baked('bomb', p, { crush: () => 9, verb: 0.3 }, (d) => {
      this.tone(d, { wave: 'sine', f0: 95, f1: 28, dur: 0.6, vol: 0.85 });
      this.noise(d, { type: 'lowpass', f0: 2600, f1: 120, dur: 0.5, vol: 0.45 });
      this.tone(d, { wave: 'square', f0: 220, f1: 45, dur: 0.18, vol: 0.12 });
    });
  }

  /** Powerup collected: a quick rising arpeggio, its shape per kind. */
  pickup(kind: string) {
    if (!this.ok('pickup', 0.05, 1)) return;
    const d = this.out({}, { echo: 0.25, verb: 0.15 });
    const shapes: Record<string, [number, number[], Wave]> = {
      spread: [523.3, [0, 4, 7, 12], 'square'],
      pierce: [659.3, [0, 7, 12, 19], 'sawtooth'],
      blast: [392, [0, 3, 7, 10], 'square'],
      seek: [587.3, [0, 5, 7, 12], 'triangle'],
      hull: [440, [0, 7, 12, 16], 'triangle'],
      bomb: [329.6, [0, 12, 0, 12], 'square'],
    };
    const [root, steps, wave] = shapes[kind] ?? [523.3, [0, 4, 7, 12], 'square'];
    const t = this.ctx!.currentTime;
    steps.forEach((s, i) => this.tone(d, { wave, f0: root * Math.pow(2, s / 12), t: t + i * 0.045, dur: 0.1, vol: 0.1 }));
  }

  /** Hit: a powerup level stripped (light) or hull (harsh). */
  hurt(hull: boolean) {
    if (!this.ok('hurt', 0.15, 2)) return;
    const d = this.out({}, { crush: hull ? 4 : 8 });
    if (hull) {
      this.tone(d, { wave: 'sawtooth', f0: 160, f1: 60, dur: 0.35, vol: 0.3 });
      this.tone(d, { wave: 'square', f0: 113, f1: 45, dur: 0.35, vol: 0.2 });
      this.noise(d, { type: 'bandpass', f0: 900, f1: 300, q: 1.5, dur: 0.3, vol: 0.4 });
    } else {
      this.tone(d, { wave: 'square', f0: 700, f1: 180, dur: 0.18, vol: 0.12 });
      this.noise(d, { type: 'highpass', f0: 2000, dur: 0.1, vol: 0.15 });
    }
  }

  /** A ship lost (or the last one). */
  shipLost(final: boolean) {
    if (!this.ok('lost', 0.5, 2)) return;
    const d = this.out({}, { crush: 5, verb: 0.5 });
    this.noise(d, { type: 'lowpass', f0: 4000, f1: 60, dur: final ? 2.5 : 1.4, vol: 0.6 });
    this.tone(d, { wave: 'square', f0: 440, f1: 30, dur: final ? 2.2 : 1.2, vol: 0.18, sweep: final ? 2.2 : 1.2 });
    this.tone(d, { wave: 'sine', f0: 80, f1: 20, dur: 1.5, vol: 0.7 });
  }

  /** Ring gate passed: a chime that climbs with the streak. */
  gate(streak: number) {
    if (!this.ok('gate', 0.05)) return;
    const d = this.out({}, { verb: 0.3 });
    // Into the ping-pong as well: the chimes trail off left and right behind you.
    const both = this.ctx!.createGain();
    both.connect(d);
    both.connect(this.gateDelay);
    this.effect.nodes.push(both);
    // A short pentatonic figure that repeats, rather than an endless climb.
    const f = 659.3 * Math.pow(2, [0, 3, 5, 7, 10][streak % 5] / 12);
    this.tone(both, { wave: 'triangle', f0: f, dur: 0.22, vol: 0.06 });
    this.tone(both, { wave: 'sine', f0: f * 2, dur: 0.12, vol: 0.02 });
  }

  // ---------------------------------------------------------------- warp: pull, launch, capture

  private pullV: { gain: GainNode; pan: StereoPannerNode; band: BiquadFilterNode; oscs: OscillatorNode[]; lp: BiquadFilterNode; lfo: OscillatorNode; depth: GainNode } | null = null;

  private buildPull() {
    const ctx = this.ctx!;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    // Tremolo: the throb quickens as you close in.
    const trem = ctx.createGain();
    trem.gain.value = 0.7;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 6;
    const depth = ctx.createGain();
    depth.gain.value = 0.3;
    lfo.connect(depth).connect(trem.gain);
    lfo.start();
    // A rushing band of noise that climbs and narrows...
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 300;
    band.Q.value = 4;
    const ng = ctx.createGain();
    ng.gain.value = 1.4;
    src.connect(band).connect(ng).connect(trem);
    src.start();
    // ...and a chord of saws (root, fifth, octave) rising under it.
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 400;
    lp.Q.value = 5;
    const oscs = [1, 1.5, 2, 2.01].map((k, i) => {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = 55 * k;
      o.detune.value = [-7, 0, 7, -3][i];
      o.connect(lp);
      o.start();
      return o;
    });
    const og = ctx.createGain();
    og.gain.value = 0.35;
    lp.connect(og).connect(trem);
    // Panned toward the gate, so you can hear where it is.
    const pan = ctx.createStereoPanner();
    trem.connect(gain).connect(pan);
    pan.connect(this.sfx);
    const v = ctx.createGain();
    v.gain.value = 0.4;
    pan.connect(v).connect(this.verb);
    this.pullV = { gain, pan, band, oscs, lp, lfo, depth };
  }

  private pullAt = 0;
  /** When the pull was last in earshot, and whether it's plugged into the mix: silent, it would still cost as much. */
  private pullHeard = 0;
  private pullOn = true;
  /** The warp gate's pull, every frame: `k` 0..1 is how close you are, `pan` where the gate is. Rises, brightens and throbs faster. */
  pull(k: number, pan = 0) {
    if (!this.running) return;
    if (!this.pullV) {
      if (k <= 0) return;
      this.buildPull();
    }
    const v = this.pullV!;
    const t = this.ctx!.currentTime;
    if (t - this.pullAt < STEER_GAP) return;
    this.pullAt = t;
    const on = this.settings.sfxOn ? 1 : 0;
    steer(v.gain.gain, on * 0.09 * k ** 1.5, t, 0.08);
    // Out of earshot, leave the rest where it is, and unplug it once it has faded.
    if (k <= 0) {
      if (this.pullOn && t - this.pullHeard > 1) {
        v.gain.disconnect();
        this.pullOn = false;
      }
      return;
    }
    this.pullHeard = t;
    if (!this.pullOn) {
      v.gain.connect(v.pan);
      this.pullOn = true;
    }
    steer(v.pan.pan, Math.max(-1, Math.min(1, pan)), t, 0.06);
    steer(v.band.frequency, 300 + 3500 * k * k, t, 0.08);
    steer(v.lp.frequency, 300 + 2600 * k, t, 0.08);
    const f = 55 * Math.pow(2, k * 1.5);
    v.oscs.forEach((o, i) => steer(o.frequency, f * [1, 1.5, 2, 2.01][i], t, 0.1));
    steer(v.lfo.frequency, 5 + 19 * k, t, 0.1);
    steer(v.depth.gain, 0.15 + 0.3 * k, t, 0.1);
  }

  /** Crossing into a gate's window: a rush that blooms out with the ripple on the ground. */
  windowIn() {
    if (!this.ok('window', 0.5, 1)) return;
    const d = this.out({}, { verb: 0.7, echo: 0.4 });
    this.noise(d, { type: 'bandpass', f0: 800, f1: 4000, q: 2, dur: 0.7, vol: 0.2, attack: 0.15 });
  }

  /** Launch: a hard crack, the sub drops out from under you, and everything tears upward into the tunnel. */
  launch() {
    if (!this.ok('launch', 0.5, 2)) return;
    // The crack and the drop get the grit; the tear upward stays clean (crushed, its quiet tail went crusty).
    const d = this.out({}, { verb: 0.5, crush: 10 });
    const clean = this.out({}, { verb: 0.5 });
    const t = this.ctx!.currentTime;
    // The crack.
    this.noise(d, { type: 'highpass', f0: 2500, f1: 600, dur: 0.25, vol: 0.5 });
    this.tone(d, { wave: 'square', f0: 220, f1: 40, dur: 0.3, vol: 0.18 });
    // The drop: a long sub fall.
    this.tone(clean, { wave: 'sine', f0: 150, f1: 28, sweep: 1.4, dur: 1.6, hold: 0.2, vol: 0.65 });
    // The tear: noise and a saw stack sweeping up into the tunnel, through a lowpass that closes as it fades.
    const lp = this.ctx!.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(9000, t);
    lp.frequency.setValueAtTime(9000, t + 1.1);
    lp.frequency.exponentialRampToValueAtTime(700, t + 3.6);
    lp.connect(clean);
    this.noise(lp, { type: 'bandpass', f0: 200, f1: 6000, sweep: 1.4, q: 1.2, dur: 2.8, hold: 0.5, vol: 0.35, attack: 0.1 });
    for (const det of [-14, 0, 14]) this.tone(lp, { wave: 'sawtooth', f0: 110, f1: 1760, sweep: 1.3, dur: 1.8, hold: 0.7, vol: 0.05, attack: 0.05, detune: det });
    // Sparks, scattered as it goes.
    for (let i = 0; i < 6; i++) this.fm(clean, { f: 1800 + Math.random() * 2500, ratio: 1.41, index: 2, dur: 0.25, vol: 0.035, t: t + 0.15 + i * 0.12 });
  }

  /** The run-in to a capture: a reverse whoosh, swelling over `T` seconds and stopping dead at the arrival. */
  captureIn(T: number) {
    if (!this.ok('capturein', 1, 2)) return;
    const d = this.out({}, { verb: 0.25 });
    const end = 0.03;
    this.noise(d, { type: 'bandpass', f0: 300, f1: 5000, sweep: T, q: 1.1, attack: T, dur: end, vol: 0.4 });
    this.noise(d, { type: 'highpass', f0: 2000, f1: 7000, sweep: T, attack: T, dur: end, vol: 0.12 });
    for (const det of [-12, 12]) this.tone(d, { wave: 'sawtooth', f0: 220, f1: 880, sweep: T, attack: T, dur: end, vol: 0.035, detune: det });
  }

  /** Captured by the next world: the warp lets go (a falling sweep), then a deep boom. */
  capture() {
    if (!this.ok('capture', 1, 2)) return;
    const d = this.out({}, { verb: 0.6, crush: 9 });
    this.noise(d, { type: 'bandpass', f0: 7000, f1: 300, q: 1.4, dur: 0.9, vol: 0.4 });
    this.tone(d, { wave: 'sine', f0: 100, f1: 30, dur: 1.6, hold: 0.15, vol: 0.7 });
    this.noise(d, { type: 'lowpass', f0: 1500, f1: 90, dur: 1.4, hold: 0.1, vol: 0.3 });
  }

  /** Breaking through a shell face. */
  punch(big: boolean) {
    if (!this.ok('punch', 0.2, 2)) return;
    const d = this.out({}, { crush: 9, verb: 0.5 });
    this.noise(d, { type: 'highpass', f0: 5000, f1: 1200, dur: big ? 0.8 : 0.5, vol: 0.35 });
    this.tone(d, { wave: 'sine', f0: 110, f1: 30, dur: 0.6, vol: big ? 0.7 : 0.4 });
    const t = this.ctx!.currentTime;
    for (let i = 0; i < 5; i++) this.fm(d, { f: 2600 + Math.random() * 1500, ratio: 1.41, index: 1.5, dur: 0.3, vol: 0.05, t: t + i * 0.05 });
  }

  /** A beacon lighting / something powering up: a held tone that swells. */
  swell(f: number, dur = 1.2) {
    if (!this.ok('swell', 0.1, 1)) return;
    const d = this.out({}, { verb: 0.6, echo: 0.3 });
    this.tone(d, { wave: 'sawtooth', f0: f, dur, vol: 0.05, attack: 0.3, detune: 8 });
    this.tone(d, { wave: 'sawtooth', f0: f * 1.5, dur, vol: 0.04, attack: 0.3, detune: -8 });
  }

  /** The latest strike's whine, so it can be cut off. */
  private charging: GainNode | null = null;

  /** A strike being called down: a whine that climbs over `T` seconds, then the crack. */
  strikeCharge(T: number, p: Pos = {}) {
    if (!this.ok('scharge', 0.3, 1)) return;
    const d = (this.charging = this.out(p, { echo: 0.15 }));
    this.tone(d, { wave: 'sawtooth', f0: 220, f1: 1760, dur: 0.3, sweep: T, vol: 0.12, attack: T });
    this.tone(d, { wave: 'square', f0: 110, f1: 880, dur: 0.3, sweep: T, vol: 0.06, attack: T });
  }

  /** The charge broken off: the whine stops dead. */
  chargeCut() {
    this.charging?.gain.setTargetAtTime(0, this.ctx!.currentTime, 0.02);
    this.charging = null;
  }

  strikeLand(p: Pos = {}) {
    if (!this.ok('sland', 0.06, 1)) return;
    const d = this.out(p, { crush: 6, verb: 0.35 });
    this.noise(d, { type: 'highpass', f0: 6000, f1: 800, dur: 0.25, vol: 0.4 });
    this.tone(d, { wave: 'sawtooth', f0: 1400, f1: 60, dur: 0.3, vol: 0.15, sweep: 0.12 });
    this.tone(d, { wave: 'sine', f0: 80, f1: 25, dur: 0.5, vol: 0.7 });
  }

  /** A long riser (the core swelling). */
  riser(dur: number) {
    if (!this.ok('riser', 1, 2)) return;
    const d = this.out({}, { verb: 0.5 });
    this.noise(d, { type: 'bandpass', f0: 200, f1: 6000, q: 4, dur, vol: 0.3, attack: dur * 0.9 });
    this.tone(d, { wave: 'sawtooth', f0: 55, f1: 440, dur, sweep: dur, vol: 0.12, attack: dur * 0.9, detune: 10 });
  }

  /** HUD blip for messages. */
  blip() {
    if (!this.ok('blip', 0.12)) return;
    const d = this.out({});
    this.tone(d, { wave: 'square', f0: 1760, dur: 0.03, vol: 0.025 });
  }
}
