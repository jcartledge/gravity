import SamJs from 'sam-js';
import type { Audio } from './audio';

/**
 * Radio voice for the big announcements: SAM (the 1982 Software Automatic Mouth) renders each line,
 * then it plays through a radio chain: a squelch click and a burst of static at each end, the voice
 * band-passed, driven a little and edged with a faint hiss. One line at a time; a short queue.
 */

/** SAM's output rate. */
const RATE = 22050;
/** Most lines waiting; beyond this, new ones are dropped (the moment has passed). */
const QUEUE = 6;
/** How much of the line is vocoded (0 = plain SAM, 1 = all vocoder). */
// The carrier chord: A minor seven, open (A2 E3 G3 C4), dark enough to sit with any of the tracks.
export const VOCODE = { mix: 0.6, chord: [110, 164.81, 196, 261.63], bands: 16 };

/**
 * Pronunciation fixes: a line's text → the SAM phonemes to say instead. Lines not listed are read
 * from their text. Worked out in the voice lab (tools/voice).
 */
export const SAY: Record<string, string> = {
  'Halo': '/HEY4LOW',
  'Vane': 'VEY4N',
  'Crown': 'KRAWN',
  'Crucible': 'KRUWSIHBAHL',
  'Core': 'KOH5R',
  'Halo open.': '/HEY4LOW OWPEHN.',
  'Vane open.': 'VEY4N OWPEHN.',
  'Crown open.': 'KRAWN OWPEHN.',
  'Hull critical.': '/HAH5L KRIHTTIHKUL.',
  'No bombs.': 'NOW BAAMZ.',
  'Crown armed. Bomb the master key.': 'KRAWN AA5RMD. BAAM DHAX MAEAESTER KIY4.',
  'Final gate.': 'FAYNAHL GEYT.',
  'Crucible. Break the anchors.': 'KRUWSIHBUL. BREY4K DHIY AENKERZ.',
  'Core. Hit the vents.': 'KOH5R. /HIHT DHAX VEHNTS.',
};

/**
 * Word fixes, for lines not listed in SAY: each word is read from here if it's listed, else from its
 * spelling. Taken from the fixed lines above, so new lines say the names (and "hull", "bombs") the same way.
 */
export const WORDS: Record<string, string> = {
  halo: '/HEY4LOW', vane: 'VEY4N', crown: 'KRAWN', crucible: 'KRUWSIHBAHL', core: 'KOH5R',
  hull: '/HAH5L', critical: 'KRIHTTIHKUL', bomb: 'BAAM', bombs: 'BAAMZ', open: 'OWPEHN',
  lost: 'LAAST', blast: 'BLAH5ST', two: 'TUW5',
};

const convert = (SamJs as unknown as { convert: (t: string) => string | false }).convert;

/** The SAM phonemes a line is said with: its SAY entry, or word by word with the WORDS fixes. */
export function phonemes(text: string): string {
  if (SAY[text]) return SAY[text];
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => {
      const m = /^(.*?)([.,!?]*)$/.exec(w)!;
      const word = m[1].toLowerCase();
      const ph = WORDS[word] ?? (word ? convert(word) : '');
      return (typeof ph === 'string' ? ph.trim() : '') + m[2];
    })
    .join(' ');
}

export class Radio {
  private sam = new SamJs({ speed: 76, pitch: 60, throat: 128, mouth: 128 });
  private cache = new Map<string, AudioBuffer>();
  /** Waiting lines, played in turn. (`kind` is kept for grouping; nothing replaces anything for now.) */
  private queue: { text: string; kind?: string; dmg: number }[] = [];
  private busyUntil = 0;
  /** How damaged the ship is, 0 (intact) .. 1 (hull gone), taken when a line is called: the comms crush with it. */
  damage: () => number = () => 0;
  /** Called as a line starts, with its length in seconds (to duck the music under it). */
  onLine: ((seconds: number) => void) | null = null;

  constructor(private audio: Audio) {}

  /** Announce `text` over the radio (dropped if sound is off, the queue is full, or it's already waiting). */
  say(text: string, kind?: string) {
    const a = this.audio;
    if (!a.running || !a.settings.sfxOn) return;
    if (this.queue.length >= QUEUE || this.queue.some((q) => q.text === text)) return;
    this.queue.push({ text, kind, dmg: this.damage() });
    this.pump();
  }

  private pump(): void {
    const ctx = this.audio.ctx!;
    if (!this.queue.length) return;
    const wait = this.busyUntil - ctx.currentTime;
    if (wait > 0) {
      setTimeout(() => this.pump(), wait * 1000 + 20);
      return;
    }
    const { text, dmg } = this.queue.shift()!;
    const buf = this.render(text);
    if (!buf) return this.pump();
    this.busyUntil = ctx.currentTime + 0.12 + buf.duration + 0.25;
    this.play(buf, dmg);
    this.onLine?.(buf.duration + 0.4);
  }

  private render(text: string) {
    let buf = this.cache.get(text);
    if (buf) return buf;
    const made = this.synth(phonemes(text), true);
    if (made) this.cache.set(text, made);
    return made;
  }

  private synth(input: string, phonetic: boolean) {
    const data = this.sam.buf32(input, phonetic);
    if (!(data instanceof Float32Array) || !data.length) return null;
    const buf = this.audio.ctx!.createBuffer(1, data.length, RATE);
    buf.getChannelData(0).set(vocode(data, VOCODE.mix));
    return buf;
  }

  /** The voice lab: say some SAM phonemes (or plain text) over the radio now, uncached. */
  preview(input: string, phonetic: boolean, dmg = 0) {
    const buf = this.synth(phonetic ? input : input.toLowerCase(), phonetic);
    if (buf) this.play(buf, dmg);
    return buf?.duration ?? 0;
  }

  private play(clean: AudioBuffer, dmg = 0) {
    const a = this.audio;
    const ctx = a.ctx!;
    const buf = crush(ctx, clean, dmg);
    const t = ctx.currentTime + 0.02;
    const v0 = t + 0.1;
    const v1 = v0 + buf.duration;

    // The set: band-limited, a little overdriven, then out with the effects.
    // Quieter dry, with sends into the shared room and reverb so it sits back in the mix.
    const out = ctx.createGain();
    out.gain.value = 0.085;
    out.connect(a.sfx);
    const wet = ctx.createGain();
    wet.gain.value = 0.6;
    out.connect(wet);
    wet.connect(a.room);
    wet.connect(a.verb);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 750; // thin, so it sits above the music rather than in it
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 3200;
    lp.Q.value = 0.9;
    const mid = ctx.createBiquadFilter();
    mid.type = 'peaking';
    mid.frequency.value = 1700;
    mid.Q.value = 1.2;
    mid.gain.value = 6;
    const drive = ctx.createWaveShaper();
    drive.curve = driveCurve();
    drive.oversample = '2x';
    hp.connect(mid).connect(drive).connect(lp).connect(out);

    // The voice.
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const vg = ctx.createGain();
    vg.gain.value = 1.6;
    src.connect(vg).connect(hp);
    src.start(v0);

    // Static: a burst as the key opens, a hiss under the voice, a burst as it closes.
    const noise = ctx.createBufferSource();
    noise.buffer = staticBuffer(ctx);
    noise.loop = true;
    const ng = ctx.createGain();
    const g = ng.gain;
    g.setValueAtTime(0, t);
    g.linearRampToValueAtTime(0.35, t + 0.01);
    g.exponentialRampToValueAtTime(0.03, v0);
    g.setValueAtTime(0.03, v1);
    g.linearRampToValueAtTime(0.3, v1 + 0.02);
    g.exponentialRampToValueAtTime(0.001, v1 + 0.2);
    noise.connect(ng).connect(hp);
    noise.start(t);
    noise.stop(v1 + 0.22);

    // Squelch clicks at each end.
    for (const [at, f] of [[t, 1400], [v1 + 0.18, 900]] as const) {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.25, at);
      og.gain.exponentialRampToValueAtTime(0.001, at + 0.03);
      o.connect(og).connect(hp);
      o.start(at);
      o.stop(at + 0.04);
    }
    noise.onended = () => { out.disconnect(); setTimeout(() => wet.disconnect(), 4000); };
  }
}

let curve: Float32Array<ArrayBuffer> | null = null;
function driveCurve() {
  if (!curve) {
    curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const x = (i / 1023) * 2 - 1;
      curve[i] = Math.tanh(x * 3) / Math.tanh(3);
    }
  }
  return curve;
}

let stat: AudioBuffer | null = null;
/** Crackly static: white noise with random pops. */
function staticBuffer(ctx: AudioContext) {
  if (stat && stat.sampleRate === ctx.sampleRate) return stat;
  const n = ctx.sampleRate;
  stat = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = stat.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (Math.random() < 0.002 ? 3 : 0.6);
  return stat;
}

/**
 * A channel vocoder, done once per line when it is rendered (then cached): the voice's level in each
 * of a set of bands shapes the same band of a buzzy carrier (saws on a chord, with a little noise for
 * the hiss of consonants). Blended with the plain voice by `mix`.
 */
function vocode(x: Float32Array, mix: number): Float32Array {
  if (mix <= 0) return x;
  const n = x.length;
  const y = new Float32Array(n);
  // The carrier.
  const car = new Float32Array(n);
  const steps = VOCODE.chord.map((f) => f / RATE);
  const ph = steps.map(() => Math.random());
  const amp = 0.8 / steps.length;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let j = 0; j < steps.length; j++) {
      ph[j] = (ph[j] + steps[j]) % 1;
      v += 2 * ph[j] - 1;
    }
    car[i] = v * amp + (Math.random() * 2 - 1) * 0.2;
  }
  const lo = 180, hi = 5200, B = VOCODE.bands, q = 5;
  const env = 1 - Math.exp(-2 * Math.PI * 30 / RATE); // envelope smoothing
  const mod = new Float32Array(n), cb = new Float32Array(n);
  for (let b = 0; b < B; b++) {
    const f = lo * Math.pow(hi / lo, b / (B - 1));
    bandpass(x, mod, f, q);
    bandpass(car, cb, f, q);
    let e = 0;
    for (let i = 0; i < n; i++) {
      e += (Math.abs(mod[i]) - e) * env;
      y[i] += cb[i] * e;
    }
  }
  // Match the plain voice's loudness, then blend.
  let px = 0, py = 0;
  for (let i = 0; i < n; i++) { px += x[i] * x[i]; py += y[i] * y[i]; }
  const k = py > 0 ? Math.sqrt(px / py) : 0;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = x[i] * (1 - mix) + y[i] * k * mix;
  return out;
}

/** Band-pass (RBJ, constant peak gain) of x into out. */
function bandpass(x: Float32Array, out: Float32Array, f: number, q: number) {
  const w = (2 * Math.PI * f) / RATE;
  const al = Math.sin(w) / (2 * q);
  const a0 = 1 + al;
  const b0 = al / a0, b2 = -al / a0, a1 = (-2 * Math.cos(w)) / a0, a2 = (1 - al) / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x[i]; y2 = y1; y1 = v;
    out[i] = v;
  }
}

/**
 * Damaged comms: fewer bits and a lower sample rate as `k` rises (0 leaves the line clean). At half
 * damage the voice turns grainy; at full it's a coarse, aliased crunch, still just about readable.
 */
function crush(ctx: BaseAudioContext, buf: AudioBuffer, k: number): AudioBuffer {
  if (k <= 0.01) return buf;
  const bits = 9 - 5 * k; // 9 bits (a little grain) .. 4 bits
  const levels = Math.pow(2, bits - 1);
  const hold = Math.max(1, Math.round(1 + 3 * k)); // keep every sample .. every 4th
  const src = buf.getChannelData(0);
  const out = ctx.createBuffer(1, src.length, buf.sampleRate);
  const d = out.getChannelData(0);
  let v = 0;
  for (let i = 0; i < src.length; i++) {
    if (i % hold === 0) v = Math.round(src[i] * levels) / levels;
    d[i] = v;
  }
  return out;
}
