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
const QUEUE = 2;

export class Radio {
  private sam = new SamJs({ speed: 76, pitch: 60, throat: 128, mouth: 128 });
  private cache = new Map<string, AudioBuffer>();
  private queue: string[] = [];
  private busyUntil = 0;
  /** Called as a line starts, with its length in seconds (to duck the music under it). */
  onLine: ((seconds: number) => void) | null = null;

  constructor(private audio: Audio) {}

  /** Announce `text` over the radio (dropped if sound is off or the queue is full). */
  say(text: string) {
    const a = this.audio;
    if (!a.running || !a.settings.sfxOn) return;
    if (this.queue.length >= QUEUE || this.queue.includes(text)) return;
    this.queue.push(text);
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
    const text = this.queue.shift()!;
    const buf = this.render(text);
    if (!buf) return this.pump();
    this.busyUntil = ctx.currentTime + 0.12 + buf.duration + 0.25;
    this.play(buf);
    this.onLine?.(buf.duration + 0.4);
  }

  private render(text: string) {
    let buf = this.cache.get(text);
    if (buf) return buf;
    const data = this.sam.buf32(text.toLowerCase());
    if (!(data instanceof Float32Array) || !data.length) return null;
    buf = this.audio.ctx!.createBuffer(1, data.length, RATE);
    buf.getChannelData(0).set(data);
    this.cache.set(text, buf);
    return buf;
  }

  private play(buf: AudioBuffer) {
    const a = this.audio;
    const ctx = a.ctx!;
    const t = ctx.currentTime + 0.02;
    const v0 = t + 0.1;
    const v1 = v0 + buf.duration;

    // The set: band-limited, a little overdriven, then out with the effects.
    // Quieter dry, with sends into the shared room and reverb so it sits back in the mix.
    const out = ctx.createGain();
    out.gain.value = 0.17;
    out.connect(a.sfx);
    const wet = ctx.createGain();
    wet.gain.value = 0.6;
    out.connect(wet);
    wet.connect(a.room);
    wet.connect(a.verb);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 380;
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
