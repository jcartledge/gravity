/**
 * Effects rendered ahead: a sound that plays often is synthesised once, off the live audio thread, into a few
 * short buffers, and played from those. Live, a kill is up to nine oscillators and noises with their filters
 * and envelopes; from a buffer it's one source, and its pitch is one number (the source's playback rate).
 *
 * Nothing waits for it: the first time a sound is asked for its takes are queued, and it's synthesised live
 * until they're all in. The recipe runs once per take, so any randomness in it makes the takes differ.
 */

/** Builds a sound into `dest`, on whichever context `dest` belongs to. Returns nothing; sources start themselves. */
export type Recipe = (dest: AudioNode) => void;

/** Longest a take can be (s). Longer sounds are cut, so play those live. */
const MAX = 5;
/** Below this a tail counts as silence, and is trimmed. */
const FLOOR = 1e-4;

export class Bakery {
  private pools = new Map<string, AudioBuffer[]>();
  /** One render at a time: there's no hurry, and a phone has other things to do. */
  private queue: Promise<void> = Promise.resolve();

  constructor(private rate: number) {}

  /** A random take of `key`, or null while they're still being made (from `recipe`, `takes` of them). */
  take(key: string, takes: number, recipe: Recipe): AudioBuffer | null {
    const pool = this.pools.get(key);
    if (!pool) {
      const made: AudioBuffer[] = [];
      this.pools.set(key, made);
      for (let i = 0; i < takes; i++)
        this.queue = this.queue.then(async () => { made.push(await this.render(recipe)); }).catch(() => { /* it stays live */ });
      return null;
    }
    return pool.length < takes ? null : pool[Math.floor(Math.random() * pool.length)];
  }

  private async render(recipe: Recipe) {
    const ctx = new OfflineAudioContext(1, Math.ceil(MAX * this.rate), this.rate);
    recipe(ctx.destination);
    const full = (await ctx.startRendering()).getChannelData(0);
    let n = full.length;
    while (n > 1 && Math.abs(full[n - 1]) < FLOOR) n--;
    const buf = ctx.createBuffer(1, n, this.rate);
    buf.getChannelData(0).set(full.subarray(0, n));
    return buf;
  }
}
