import { Base, midi, type Music } from './music';
import type { WingName } from './waves';

/**
 * The waves' leitmotif: a short figure over whatever track is playing, in its tempo and on its bar, so it works
 * on any world. Every wing's is built on the same opening (A, C, up to E), in its own rhythm and voice.
 *
 * A wave states it in full as it arrives, a call and an answer, two bars each; after that only the call comes
 * round, every four bars, so it isn't always there. It thins with the wave: every note has a rank, and drops out
 * once there aren't enough of them left to carry it, down to the opening note alone for the last one. Clearing the
 * wave resolves it.
 */

/** Step (sixteenths, over two bars), degree of A minor pentatonic (5 is the octave), length in steps, rank: it plays while more than this share of the wave is left. */
type Note = [step: number, degree: number, len: number, rank: number];

interface Figure {
  call: Note[];
  answer: Note[];
  voice(m: Motif, t: number, n: number, d: number): void;
}

const SCALE = [0, 3, 5, 7, 10];
/** A degree as semitones above A. */
const semis = (d: number) => SCALE[((d % 5) + 5) % 5] + 12 * Math.floor(d / 5);

/** Which degrees belong to the chord on each root the tracks use (by semitones above A): held notes move to the nearest. */
const CHORDS: Record<number, number[]> = {
  0: [0, 1, 3, 4], // Am7
  1: [2, 4], // Bb
  3: [1, 3, 4], // C
  5: [2, 0], // D
  7: [3, 4], // Em
  8: [0, 1], // F
  10: [4, 2], // G
};

function settle(d: number, root: number) {
  const ok = CHORDS[(((root - 45) % 12) + 12) % 12];
  if (!ok) return d;
  for (const k of [0, -1, 1, -2, 2]) if (ok.includes((((d + k) % 5) + 5) % 5)) return d + k;
  return d;
}

const FIGURES: Record<WingName, Figure> = {
  // Kettle's: a plain little fanfare, brassy.
  raider: {
    call: [[0, 0, 2, 0], [3, 1, 2, 0.45], [6, 3, 4, 0.15], [12, 2, 2, 0.7], [14, 3, 2, 0.85], [16, 4, 6, 0.3], [24, 3, 2, 0.6], [26, 2, 4, 0.8]],
    answer: [[0, 0, 2, 0], [3, 1, 2, 0.45], [6, 3, 4, 0.15], [14, 2, 2, 0.7], [16, 1, 4, 0.3], [22, -1, 2, 0.6], [24, 0, 6, 0.2]],
    voice: (m, t, n, d) => m.brass(t, n, d, 1),
  },
  // Mire's: long, low tolling.
  sower: {
    call: [[0, 0, 8, 0], [10, 1, 4, 0.4], [16, 3, 8, 0.2], [26, 2, 5, 0.6]],
    answer: [[0, 0, 8, 0], [8, 1, 3, 0.7], [12, 3, 4, 0.4], [20, -1, 8, 0.2]],
    voice: (m, t, n, d) => m.toll(t, n - 12, d),
  },
  // Vane's: threes against the bar, interlocking, glassy.
  lattice: {
    call: [[0, 0, 2, 0], [3, 1, 2, 0.3], [6, 3, 2, 0.15], [9, 5, 2, 0.55], [12, 3, 2, 0.75], [15, 1, 2, 0.85], [18, 4, 2, 0.4], [21, 3, 2, 0.65], [24, 5, 4, 0.25]],
    answer: [[0, 0, 2, 0], [3, 1, 2, 0.3], [6, 3, 2, 0.15], [9, 4, 2, 0.55], [12, 3, 2, 0.75], [15, 2, 2, 0.85], [18, 1, 2, 0.4], [24, 0, 4, 0.2]],
    voice: (m, t, n, d) => m.glass(t, n + 12, d),
  },
  // Halo's: quick stabbing runs up to the held note.
  strafer: {
    call: [[0, 0, 1, 0], [1, 1, 1, 0.5], [2, 3, 4, 0.1], [10, 2, 1, 0.65], [11, 3, 1, 0.8], [12, 4, 4, 0.35], [18, 3, 1, 0.6], [19, 2, 1, 0.85], [20, 1, 4, 0.25], [28, 0, 2, 0.7]],
    answer: [[0, 0, 1, 0], [1, 1, 1, 0.5], [2, 3, 4, 0.1], [10, 4, 1, 0.65], [11, 3, 1, 0.8], [12, 2, 4, 0.35], [20, -1, 1, 0.6], [21, 0, 1, 0.85], [22, 0, 6, 0.2]],
    voice: (m, t, n, d) => m.zip(t, n, d),
  },
  // Crown's: slow and heavy, in fifths.
  warden: {
    call: [[0, 0, 6, 0], [6, 1, 2, 0.45], [8, 3, 8, 0.2], [20, 2, 3, 0.65], [24, 1, 6, 0.35]],
    answer: [[0, 0, 6, 0], [6, 1, 2, 0.45], [8, 3, 6, 0.2], [16, 4, 4, 0.55], [22, 2, 2, 0.8], [24, 0, 8, 0.3]],
    voice: (m, t, n, d) => { m.brass(t, n - 12, d, 0.8); m.brass(t, n - 5, d, 0.45); },
  },
};

/** A above middle C: over the basses and pads, and in reach of a phone's speaker. */
const HOME = 69;
/** The last step of the opening statement: from here on, only the call. */
const STATED = 64;
/** Its level in the music, by wing: measured to sit just over the tracks where they have their tunes. */
const LEVEL: Record<WingName, number> = { raider: 5, sower: 4, lattice: 4, strafer: 4.5, warden: 6 };

export class Motif extends Base {
  bpm = 120;
  private wing: WingName | null = null;
  private left = 0;
  /** Steps since the figure began; -1 while it waits for a bar. */
  private k = -1;
  private resolving = -1;
  private last: WingName = 'raider';
  private hall: GainNode;

  constructor(m: Music) {
    super(m.ctx, m.noise, m);
    this.hall = this.bus(0.35, 0.22);
    this.out.gain.value = LEVEL[this.last];
  }

  /** Every frame: the wing that's here (null for none), and how much of it is left, 1 (all) down to 0. */
  set(wing: WingName | null, left: number) {
    if (wing !== this.wing) this.k = -1;
    this.wing = wing;
    this.left = left;
    if (wing && wing !== this.last) {
      this.last = wing;
      this.out.gain.setTargetAtTime(LEVEL[wing], this.ctx.currentTime, 0.02);
    }
  }

  /** The wave's been cleared: resolve. (Not called when you leave one behind: it just stops.) */
  clear() {
    this.resolving = 0;
  }

  /** Is it taking the lead just now? The tracks' own tunes give way. */
  get leading() {
    return this.resolving >= 0 || (this.wing !== null && this.k >= 0 && (this.k < STATED || this.k % 64 < 32));
  }

  /** The track changed, and its bar with it: wait for the next one. */
  realign() {
    this.k = -1;
  }

  step(n: number, t: number, root = 45) {
    const st = this.beat / 4;
    // Resolved on the next eighth: up the opening, and home.
    if (this.resolving > 0 || (this.resolving === 0 && n % 2 === 0)) {
      const i = [0, 2, 4].indexOf(this.resolving);
      if (i >= 0) FIGURES[this.last].voice(this, t, HOME + semis([1, 3, 5][i]), st * [2, 2, 8][i]);
      this.resolving = this.resolving >= 4 ? -1 : this.resolving + 1;
    }
    if (!this.wing) return;
    if (this.k < 0) {
      if (n % 16) return;
      this.k = 0;
    }
    const k = this.k++;
    const part = k % 64;
    if (part >= 32 && k >= STATED) return; // resting
    const fig = FIGURES[this.wing];
    for (const [at, d, len, rank] of part < 32 ? fig.call : fig.answer) {
      if (at !== part % 32 || rank >= this.left) continue;
      fig.voice(this, t, HOME + semis(len >= 4 ? settle(d, root) : d), len * st);
    }
  }

  // ---- voices

  /** Two saws, a little apart, with a bite on the front. */
  brass(t: number, n: number, d: number, vol: number) {
    for (const det of [-7, 7]) this.note(t, n, { wave: 'sawtooth', a: 0.012, d: d * 1.5 + 0.1, vol: 0.075 * vol, cutoff: 1100, fenv: 3, q: 1.5, detune: det, dest: this.hall });
  }

  toll(t: number, n: number, d: number) {
    this.bell(t, n, 0.13, d * 1.5 + 0.6, 2, this.hall);
    this.note(t, n + 12, { wave: 'triangle', d: d + 0.3, vol: 0.05, dest: this.hall });
  }

  glass(t: number, n: number, d: number) {
    this.bell(t, n, 0.06, d + 0.35, 3, this.hall);
    this.note(t, n - 12, { wave: 'triangle', d: d + 0.1, vol: 0.06, dest: this.hall });
  }

  /** A square that snaps up onto its note. */
  zip(t: number, n: number, d: number) {
    const c = this.ctx;
    const o = c.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(midi(n - 5), t);
    o.frequency.exponentialRampToValueAtTime(midi(n), t + 0.03);
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 2600;
    const g = c.createGain();
    const len = d * 1.4 + 0.08;
    this.env(g.gain, t, 0.003, 0.08, len);
    o.connect(f).connect(g).connect(this.hall);
    o.start(t);
    o.stop(t + len + 0.05);
    this.free(o, g);
  }
}
