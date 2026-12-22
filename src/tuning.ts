// Difficulty toggles, switched in the sound panel and kept between visits. Each is a change being tried
// out against how the game played before it; all on is the intended balance.

export interface Tuning {
  /** A hit strips every level of your most recent weapon, not just one level. */
  weaponLoss: boolean;
  /** Only a fast wave clear pays a pickup. */
  fastDrops: boolean;
  /** Some enemies fire hardened bullets that only pierce shots knock out (more on deeper worlds). */
  hardBullets: boolean;
  /** Your shots knock out enemy bullets only on a near-direct hit. */
  tightCancel: boolean;
}

const KEY = 'gravity.tuning';

export const TUNE: Tuning = { weaponLoss: true, fastDrops: true, hardBullets: true, tightCancel: true };

try { Object.assign(TUNE, JSON.parse(localStorage.getItem(KEY) ?? '{}')); } catch { /* blocked storage: defaults */ }

export function saveTuning() {
  try { localStorage.setItem(KEY, JSON.stringify(TUNE)); } catch { /* private mode */ }
}

export const TUNE_LABELS: Record<keyof Tuning, string> = {
  weaponLoss: 'Hit loses weapon',
  fastDrops: 'Fast clears pay',
  hardBullets: 'Hard bullets',
  tightCancel: 'Tight cancel',
};
