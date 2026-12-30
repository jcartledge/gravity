import { steer } from './audio';
import { Base, midi, type Music } from './music';
import type { WingName } from './waves';

/**
 * The waves' motifs: a figure over whatever track is playing, in its tempo, on its bar and its chords, so it works
 * on any world. Each wing is one of the lead sounds of the 90s underground, with a riff in that style:
 *
 *   raider   rave plucks: a stab sound, but one note at a time, bouncing in threes up and down the chord
 *   strafer  a hoover, gliding between its notes and falling off the long ones
 *   sower    a talking electro bass
 *   lattice  a goa arpeggio, rolling in sixteenths through a resonant sweep
 *   warden   dub techno: a dark chord broken into a few wide steps, left to the echo to join up
 *
 * A wave states its figure in full as it arrives, four bars; after that only the first two bars come round, with
 * two of rest, so it isn't always there. It thins with the wave: every note has a rank, and drops out once there
 * aren't enough of them left to carry it, while the echo comes up to fill the space. Clearing the wave resolves it.
 *
 * All of them are single lines. Whole chords were too thick, and clashed with some tracks' own.
 *
 * To sit in the track rather than on it: it ducks under the track's kick, it's wide and echoing in the track's own
 * tempo, and the dry sound comes from where the wave is, duller and wetter the further off.
 */

/**
 * Step (sixteenths), note, length in steps, rank: it plays while more than this share of the wave is left. Notes are
 * degrees of A minor (7 is the octave); for the arps, steps up the track's chord (0 root, 1 third, 2 fifth, 3 octave..).
 */
type Note = [step: number, degree: number, len: number, rank: number];

interface Figure {
  /** Four bars. */
  notes: Note[];
  /** On clearing the wave, from the next eighth. */
  resolve: Note[];
  /** `arp`: made of the notes of whatever chord the track is on, so it fits anywhere. Otherwise a line in A, its long notes fitted to the chord. */
  arp?: boolean;
  /** Echo and reverb, at full strength; the echo comes up from here as the wave thins. */
  echo: number;
  verb: number;
  /** Measured, so they all sit 5 to 10 dB under the track (above its bass). */
  level: number;
}

/** The arpeggio: which of its sixteenths go first as the wave thins, and its climb. */
const ARP_RANK = [0, 0.85, 0.4, 0.7, 0.25, 0.9, 0.55, 0.75, 0.15, 0.8, 0.45, 0.65, 0.3, 0.95, 0.5, 0.6];
const ARP = [[0, 4, 7, 4, 9, 7, 4, 11], [0, 4, 7, 4, 10, 9, 7, 4]];
const arp = Array.from({ length: 64 }, (_, i): Note => [i, ARP[(i >> 4) % 2][(i * (i % 32 < 24 ? 1 : 3)) % 8], 1, ARP_RANK[i % 16]])
  .filter(([i]) => ![5, 13].includes(i % 16)); // a couple of holes, so it breathes

const FIGURES: Record<WingName, Figure> = {
  raider: {
    arp: true,
    notes: [
      [0, 0, 1, 0], [3, 2, 1, 0.35], [6, 3, 2, 0.15], [8, 5, 1, 0.6], [11, 4, 1, 0.45], [14, 3, 1, 0.75],
      [16, 3, 1, 0.25], [19, 2, 1, 0.5], [22, 4, 2, 0.4], [24, 3, 1, 0.85], [27, 2, 1, 0.7], [30, 1, 1, 0.9],
      [32, 0, 1, 0], [35, 2, 1, 0.35], [38, 3, 2, 0.15], [40, 5, 1, 0.6], [43, 6, 1, 0.45], [46, 5, 1, 0.75],
      [48, 4, 1, 0.25], [51, 3, 1, 0.5], [54, 5, 2, 0.4], [56, 4, 1, 0.8], [58, 3, 1, 0.7], [60, 2, 1, 0.65], [62, 1, 1, 0.9],
    ],
    resolve: [[0, 2, 1, 0], [2, 4, 1, 0], [4, 6, 4, 0]],
    echo: 0.3, verb: 0.2, level: 1.55,
  },
  strafer: {
    notes: [
      [0, 0, 3, 0], [3, 2, 3, 0.4], [6, 4, 9, 0.15], [16, 3, 3, 0.55], [19, 2, 3, 0.7], [22, 0, 6, 0.3], [30, -1, 2, 0.8],
      [32, 0, 3, 0], [35, 2, 3, 0.4], [38, 7, 9, 0.15], [48, 6, 3, 0.55], [51, 4, 3, 0.7], [54, 2, 4, 0.3], [59, 3, 2, 0.8], [61, 1, 3, 0.6],
    ],
    resolve: [[0, 4, 2, 0], [2, 6, 2, 0], [4, 7, 10, 0]],
    echo: 0.22, verb: 0.3, level: 0.48,
  },
  sower: {
    notes: [
      [0, 0, 2, 0], [3, 0, 1, 0.5], [6, 7, 1, 0.3], [10, 0, 1, 0.7], [11, 2, 3, 0.15],
      [16, 0, 2, 0.4], [19, 0, 1, 0.8], [22, 6, 1, 0.6], [24, 4, 2, 0.35], [27, 3, 1, 0.85], [28, 2, 3, 0.55],
      [32, 0, 2, 0], [35, 0, 1, 0.5], [38, 7, 1, 0.3], [42, 0, 1, 0.7], [43, 3, 3, 0.15],
      [48, 4, 2, 0.4], [51, 4, 1, 0.8], [53, 3, 1, 0.75], [54, 2, 2, 0.35], [58, -1, 4, 0.2],
    ],
    resolve: [[0, 0, 1, 0], [1, 0, 1, 0], [3, -3, 1, 0], [4, 0, 6, 0]],
    echo: 0.2, verb: 0.15, level: 2.2,
  },
  lattice: {
    notes: arp,
    resolve: [[0, 0, 1, 0], [1, 2, 1, 0], [2, 4, 1, 0], [3, 7, 1, 0], [4, 9, 1, 0], [5, 11, 1, 0], [6, 14, 4, 0]],
    echo: 0.3, verb: 0.25, level: 1.6,
  },
  warden: {
    arp: true,
    notes: [
      [0, 0, 4, 0], [2, 2, 3, 0.35], [4, 4, 5, 0.2], [11, 3, 3, 0.65],
      [18, 2, 3, 0.5], [20, 4, 3, 0.3], [22, 5, 5, 0.75],
      [32, 0, 4, 0], [34, 2, 3, 0.35], [36, 4, 5, 0.2], [43, 6, 3, 0.65],
      [50, 5, 3, 0.5], [52, 4, 3, 0.3], [54, 2, 5, 0.75], [60, 1, 3, 0.85],
    ],
    resolve: [[0, 0, 3, 0], [2, 2, 3, 0], [4, 4, 3, 0], [6, 6, 8, 0]],
    echo: 0.45, verb: 0.35, level: 0.62,
  },
};

const MINOR = [0, 2, 3, 5, 7, 8, 10];
const wrap = (d: number) => ((d % 7) + 7) % 7;
/** A degree as semitones above A; `flat`: with the second flattened. */
const semis = (d: number, flat = false) => MINOR[wrap(d)] + 12 * Math.floor(d / 7) - (flat && wrap(d) === 1 ? 1 : 0);
/** Which degree a track's root is (B flat counts as the second: see `flat`). */
const degreeOf = (root: number) => {
  const pc = (((root - 45) % 12) + 12) % 12;
  return pc === 1 ? 1 : Math.max(0, MINOR.indexOf(pc));
};
/** The nearest note to `d` in the seventh chord on degree `r`. */
const settle = (d: number, r: number) => [0, -1, 1].map((k) => d + k).find((x) => wrap(x - r) % 2 === 0) ?? d;

/** A above middle C. */
const HOME = 69;
/** Steps in the whole figure, and in the part that comes round again. */
const WHOLE = 64, AGAIN = 32;
/** Seconds after its last note before it's unplugged: long enough for the echoes. */
const TAIL = 8;

const DRIVE = (() => {
  const k = new Float32Array(512);
  for (let i = 0; i < 512; i++) { const x = (i / 511) * 2 - 1; k[i] = Math.tanh(x * 2) / Math.tanh(2); }
  return k;
})();

export class Motif extends Base {
  bpm = 0;
  private wing: WingName | null = null;
  private left = 0;
  /** Steps since the figure began; -1 while it waits for a bar. */
  private k = -1;
  private resolving = -1;
  private last: WingName = 'raider';
  /** Where the voices go in. */
  private bus0: GainNode;
  /** Ducked by the track's kick. */
  private pump: GainNode;
  private air: BiquadFilterNode;
  private pan: StereoPannerNode;
  private near: GainNode;
  private toEcho: GainNode;
  private toVerb: GainNode;
  private delays: DelayNode[];
  private plugged = false;
  private lastNote = 0;
  private placedAt = 0;
  /** The track has been to B flat (Vane), so it's Phrygian: B is out. */
  private flat = false;
  /** The hoover's last pitch, to glide from. */
  private from = 0;

  constructor(m: Music) {
    super(m.ctx, m.noise, m);
    const c = this.ctx;
    this.verb.disconnect();
    this.bus0 = c.createGain();
    const drive = c.createWaveShaper();
    drive.curve = DRIVE;
    // Out of the way of the kick and bass.
    const low = c.createBiquadFilter();
    low.type = 'highpass';
    low.frequency.value = 170;
    this.pump = c.createGain();
    this.bus0.connect(drive).connect(low).connect(this.pump);
    // Dry: from where the wave is.
    this.air = c.createBiquadFilter();
    this.air.type = 'lowpass';
    this.air.frequency.value = 5000;
    this.air.Q.value = 0.5;
    this.pan = c.createStereoPanner();
    this.near = c.createGain();
    this.pump.connect(this.air).connect(this.near).connect(this.pan).connect(this.out);
    // Wide: a short swaying delay each side.
    for (const [side, rate, base] of [[-0.9, 0.37, 0.013], [0.9, 0.53, 0.019]] as const) {
      const d = c.createDelay(0.05);
      d.delayTime.value = base;
      const lfo = c.createOscillator();
      lfo.frequency.value = rate;
      const depth = c.createGain();
      depth.gain.value = 0.003;
      lfo.connect(depth).connect(d.delayTime);
      lfo.start();
      const g = c.createGain();
      g.gain.value = 0.4;
      const p = c.createStereoPanner();
      p.pan.value = side;
      this.air.connect(d).connect(g).connect(p).connect(this.out);
    }
    // Echo: ping-pong, dotted eighths in the track's tempo (see tempo()), each repeat darker.
    this.toEcho = c.createGain();
    const l = c.createDelay(1), r = c.createDelay(1);
    this.delays = [l, r];
    const tone = c.createBiquadFilter();
    tone.type = 'bandpass';
    tone.frequency.value = 1300;
    tone.Q.value = 0.5;
    const fb = c.createGain();
    fb.gain.value = 0.5;
    const both = c.createChannelMerger(2);
    this.air.connect(this.toEcho).connect(l).connect(r).connect(tone).connect(fb).connect(l);
    l.connect(both, 0, 0);
    r.connect(both, 0, 1);
    both.connect(this.out);
    this.toVerb = c.createGain();
    this.air.connect(this.toVerb).connect(this.verb);
    both.connect(this.toVerb);
    this.voice(this.last);
  }

  /** Every frame: the wing that's here (null for none), and how much of it is left, 1 (all) down to 0. */
  set(wing: WingName | null, left: number) {
    if (wing !== this.wing) this.k = -1;
    if (wing && (wing !== this.last || Math.abs(left - this.left) > 0.01)) this.voice(wing, left);
    this.wing = wing;
    this.left = left;
  }

  /** Where the wave is: `pan` -1..1, `far` 0 (on top of you) .. 1. */
  place(pan: number, far: number) {
    const t = this.ctx.currentTime;
    if (t - this.placedAt < 0.05) return;
    this.placedAt = t;
    steer(this.pan.pan, Math.max(-1, Math.min(1, pan)), t, 0.12);
    steer(this.air.frequency, 700 + 6500 * (1 - Math.min(1, far)) ** 2, t, 0.15);
    steer(this.near.gain, 1 - 0.6 * Math.min(1, far), t, 0.15);
  }

  /** The sends and level for a wing with this much of it left. */
  private voice(wing: WingName, left = 1) {
    this.last = wing;
    const f = FIGURES[wing];
    const t = this.ctx.currentTime;
    this.toEcho.gain.setTargetAtTime(f.echo * (1.8 - 0.8 * left), t, 0.2);
    this.toVerb.gain.setTargetAtTime(f.verb, t, 0.2);
    this.out.gain.setTargetAtTime(f.level, t, 0.05);
  }

  /** The wave's been cleared: resolve. (Not called when you leave one behind: it just stops.) */
  clear() {
    this.resolving = 0;
  }

  /** Is it taking the lead just now? The tracks' own tunes give way. */
  get leading() {
    return this.resolving >= 0 || (this.wing !== null && this.k >= 0 && (this.k < WHOLE || this.k % WHOLE < AGAIN));
  }

  realign() {
    this.k = -1;
    this.flat = false;
  }

  kicked(t: number, vol: number) {
    if (!this.plugged) return;
    const g = this.pump.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime(1 - 0.65 * Math.min(1, vol), t, 0.004);
    g.setTargetAtTime(1, t + 0.05, this.beat * 0.22);
  }

  /** On the track's clock: the echo follows its tempo, and it's only plugged in while there's something to hear. */
  private tend(t: number) {
    const d = (this.beat / 4) * 3;
    if (Math.abs(this.delays[0].delayTime.value - d) > 1e-4) for (const x of this.delays) x.delayTime.value = d;
    if (this.plugged && t - this.lastNote > TAIL) this.plug(false);
  }

  private plug(on: boolean) {
    this.plugged = on;
    if (on) {
      this.m.join(this.out);
      this.verb.connect(this.m.verb);
    } else {
      this.out.disconnect();
      this.verb.disconnect();
    }
  }

  step(n: number, t: number, root = 45) {
    this.tend(t);
    // Resolves from the next eighth.
    if (this.resolving > 0 || (this.resolving === 0 && n % 2 === 0)) {
      const fig = FIGURES[this.last];
      for (const x of fig.resolve) if (x[0] === this.resolving) this.play(this.last, t, x, 45);
      this.resolving = this.resolving >= fig.resolve[fig.resolve.length - 1][0] ? -1 : this.resolving + 1;
    }
    if (!this.wing) return;
    if (this.k < 0) {
      if (n % 16) return;
      this.k = 0;
    }
    const k = this.k++;
    if (k >= WHOLE && k % WHOLE >= AGAIN) return; // resting
    for (const x of FIGURES[this.wing].notes) if (x[0] === k % WHOLE && x[3] < this.left) this.play(this.wing, t, x, root);
  }

  private play(wing: WingName, t: number, [at, deg, len, rank]: Note, root: number) {
    if (!this.plugged) this.plug(true);
    this.lastNote = t;
    const d = (len * this.beat) / 4;
    const r = degreeOf(root);
    if ((root - 45) % 12 === 1) this.flat = true;
    // The notes that last longest into the thinning are the ones to lean on.
    const acc = rank < 0.3 ? 1 : 0.75;
    if (FIGURES[wing].arp) {
      // Up the triad on the track's root, which is kept within a fourth or so of A.
      const n = HOME - 12 + semis((r > 3 ? r - 7 : r) + (deg % 3) * 2 + Math.floor(deg / 3) * 7, this.flat);
      if (wing === 'raider') this.stab(t, n, d, acc);
      else this.dub(t, n, d, acc);
      return;
    }
    const n = HOME + semis(len >= 3 || wing === 'lattice' ? settle(deg, r) : deg, this.flat);
    if (wing === 'strafer') this.hoover(t, n - 12, d, acc, len);
    else if (wing === 'sower') this.talk(t, n - 24, d, acc, at);
    else this.zing(t, n - 12, d, acc, at);
  }

  // ---- voices

  /** The rave pluck: all attack, its filter snapping shut. */
  private stab(t: number, n: number, d: number, acc: number) {
    const c = this.ctx;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = 3;
    f.frequency.setValueAtTime(5200 * acc, t);
    f.frequency.exponentialRampToValueAtTime(700, t + 0.1 + d);
    const g = c.createGain();
    const len = 0.13 + d * 0.9;
    this.env(g.gain, t, 0.002, 0.085 * acc, len);
    f.connect(g).connect(this.bus0);
    for (const [type, det] of [['sawtooth', -9], ['square', 8]] as [OscillatorType, number][]) {
      const o = c.createOscillator();
      o.type = type;
      o.frequency.value = midi(n);
      o.detune.value = det;
      o.connect(f);
      o.start(t);
      o.stop(t + len + 0.05);
      this.free(o, g);
    }
  }

  /** The hoover: a fat detuned stack with its octave below, sliding in from the last note, and falling off the end of a long one. */
  private hoover(t: number, n: number, d: number, acc: number, len: number) {
    const c = this.ctx;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.Q.value = 2;
    f.frequency.setValueAtTime(1400, t);
    f.frequency.exponentialRampToValueAtTime(4200 * acc, t + 0.08);
    f.frequency.exponentialRampToValueAtTime(1300, t + d + 0.15);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.085 * acc, t + 0.015);
    g.gain.setValueAtTime(0.085 * acc, t + d * 0.8);
    g.gain.linearRampToValueAtTime(0, t + d + 0.12);
    f.connect(g).connect(this.bus0);
    const from = this.from && t - this.lastHoover < 0.6 ? this.from : n - 7;
    for (const [oct, type, det] of [[0, 'sawtooth', -16], [0, 'sawtooth', 0], [0, 'sawtooth', 17], [-12, 'square', 5]] as [number, OscillatorType, number][]) {
      const o = c.createOscillator();
      o.type = type;
      o.detune.value = det;
      o.frequency.setValueAtTime(midi(from + oct), t);
      o.frequency.exponentialRampToValueAtTime(midi(n + oct), t + 0.055);
      if (len >= 6) {
        o.frequency.setValueAtTime(midi(n + oct), t + d * 0.55);
        o.frequency.exponentialRampToValueAtTime(midi(n + oct - 5), t + d + 0.12);
      }
      o.connect(f);
      o.start(t);
      o.stop(t + d + 0.16);
      this.free(o, g);
    }
    this.from = n;
    this.lastHoover = t + d;
  }
  private lastHoover = -1;

  /** The talking bass: a saw through two formants that move from one vowel to another as it sounds. */
  private talk(t: number, n: number, d: number, acc: number, at: number) {
    const c = this.ctx;
    const vowels = [[700, 1150], [420, 900], [330, 2100], [560, 1750]]; // ah, oh, ee, eh
    // The end of the second bar, and the resolve, have vowels of their own: as they fell, they said "funkytown".
    const v = this.resolving >= 0 ? 2 + ((at >> 1) & 1) : at * 3 + (at >= 24 && at < 32 ? 2 : 0)
    const a = vowels[v % 4], b = vowels[(v + 1) % 4];
    const o = c.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(midi(n + 5), t);
    o.frequency.exponentialRampToValueAtTime(midi(n), t + 0.03);
    const g = c.createGain();
    const len = d + 0.09;
    this.env(g.gain, t, 0.004, 0.42 * acc, len * 1.6);
    for (const i of [0, 1]) {
      const f = c.createBiquadFilter();
      f.type = 'bandpass';
      f.Q.value = 6;
      f.frequency.setValueAtTime(a[i], t);
      f.frequency.exponentialRampToValueAtTime(b[i], t + len);
      o.connect(f).connect(g);
    }
    g.connect(this.bus0);
    o.start(t);
    o.stop(t + len * 1.6 + 0.05);
    this.free(o, g);
  }

  /** The goa line: a saw with a wet, resonant bite that opens across the four bars and shuts again. */
  private zing(t: number, n: number, d: number, acc: number, at: number) {
    const open = 0.5 - 0.5 * Math.cos((at / WHOLE) * Math.PI * 2);
    this.note(t, n, { wave: 'sawtooth', a: 0.002, d: d * 1.1 + 0.03, vol: 0.13 * acc, cutoff: 420 + 900 * open, fenv: 3.2, q: 11, dest: this.bus0 });
  }

  /** The dub note: soft on the front, dark, and left to the echo. */
  private dub(t: number, n: number, d: number, acc: number) {
    this.chord(t, [n], { a: 0.008, hold: d * 0.45, r: 0.3 + d * 0.7, vol: 0.12 * acc, cutoff: 2100 * acc, sweep: 600, dest: this.bus0, detunes: [-10, 9] });
  }
}
