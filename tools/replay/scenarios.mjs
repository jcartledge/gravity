// What the replay check plays. `at` is a frame (60 a second). O hands the ship to the autopilot.
const O = (at) => ({ at, key: 'KeyO' });
const MIN = 3600;

/** Shift+number: jump to a world fully loaded. */
const jump = (at, n) => ({ at, key: `Digit${n}`, shift: true });
/** Lose this many ships in a row, from frame `at`, with time between for the out-of-body view. */
const deaths = (at, n) => Array.from({ length: n }, (_, i) => ({ at: at + i * 400, lose: 9 }));

export const scenarios = [
  // Ordinary play.
  { name: 'start-a', seed: 1, frames: 2.5 * MIN, steps: [O(1)] },
  { name: 'start-b', seed: 2, frames: 2.5 * MIN, steps: [O(1)] },
  { name: 'by-hand', seed: 3, frames: MIN, steps: [{ at: 1, hold: 'KeyA' }, { at: 60, release: 'KeyA' }, { at: 80, hold: 'KeyS' }, { at: 140, key: 'Space' },
    { at: 200, release: 'KeyS' }, { at: 260, hold: 'KeyD' }, { at: 300, hold: 'KeyW' }, { at: 420, release: 'KeyD' }, { at: 700, release: 'KeyW' }] },
  { name: 'halo', seed: 4, frames: 2 * MIN, steps: [jump(5, 2), O(6)] },
  { name: 'mire-hollow', seed: 5, frames: 2.5 * MIN, steps: [jump(5, 3), O(6)] },
  { name: 'hollow-out', seed: 6, frames: 2.5 * MIN, steps: [jump(5, 4), O(6)] },
  { name: 'vane', seed: 7, frames: 2 * MIN, steps: [jump(5, 5), O(6)] },
  // Crown to the end: the master key, the final gate, the slide, the fight, and the new game after it.
  { name: 'master-key', seed: 8, frames: 3.5 * MIN, steps: [jump(5, 6), O(6), { at: 60, arm: true }] },
  { name: 'master-key-from-afar', seed: 9, frames: MIN, steps: [O(1), { at: 60, arm: true }, jump(300, 6), O(301)] },
  { name: 'slide-into-fight', seed: 10, frames: 1.5 * MIN, steps: [jump(5, 7), O(6)] },
  { name: 'fight', seed: 11, frames: 2.5 * MIN, steps: [jump(5, 8), O(6)] },
  { name: 'core-to-win', seed: 12, frames: 1.5 * MIN, steps: [jump(5, 9), O(6), { at: 900, skipStage: true }, { at: 1500, skipStage: true }, { at: 2100, skipStage: true }] },
  // Losing ships, the end of the game, and starting again.
  { name: 'game-over', seed: 13, frames: 1.5 * MIN, steps: [O(1), ...deaths(300, 3), { at: 1130, key: 'KeyA' }, { at: 1700, key: 'KeyA' }, O(1701)] },
  { name: 'death-in-warp', seed: 14, frames: MIN, steps: [{ at: 5, startTransit: 'Mire' }, O(6), ...deaths(120, 3), { at: 1500, key: 'KeyA' }] },
  { name: 'death-in-slide', seed: 15, frames: MIN, steps: [jump(5, 7), O(6), ...deaths(200, 3), { at: 1700, key: 'KeyA' }] },
  { name: 'death-in-fight', seed: 16, frames: MIN, steps: [jump(5, 9), O(6), ...deaths(600, 3), { at: 2100, key: 'KeyA' }, O(2101)] },
  { name: 'restart-anywhere', seed: 17, frames: 1.2 * MIN, steps: [O(1), { at: 200, key: 'KeyR' }, { at: 260, startTransit: 'Mire' }, { at: 400, key: 'KeyR' },
    jump(600, 7), { at: 900, key: 'KeyR' }, jump(1100, 8), { at: 1500, key: 'KeyR' }, jump(1700, 9), { at: 1800, key: 'KeyR' }, jump(2000, 9), { at: 2600, key: 'KeyR' }, O(2601)] },
  { name: 'pause', seed: 18, frames: MIN, steps: [O(1), { at: 200, key: 'KeyP' }, { at: 400, key: 'KeyP' }, { at: 500, startTransit: 'Mire' }, { at: 600, key: 'KeyP' }, { at: 700, key: 'KeyP' }, O(701)] },
  { name: 'jumps', seed: 19, frames: MIN, steps: [...[2, 3, 4, 5, 6, 1].map((n, i) => jump(5 + i * 200, n)), { at: 1300, key: 'KeyC', shift: true }, { at: 1600, key: 'KeyK', shift: true }, { at: 1900, key: 'KeyR' }, { at: 2000, key: 'KeyJ', shift: true }] },
  // Restarting clears everything: a pause, and a wave waiting on Crown.
  { name: 'restart-paused', seed: 20, frames: 900, steps: [{ at: 60, arm: true }, { at: 120, expect: { masterWave: true } }, { at: 130, key: 'KeyP' }, { at: 200, key: 'KeyR' },
    { at: 280, expect: { paused: false, pauseK: 0, masterWave: false, phase: 'off', world: 'Kettle', lives: 3, score: 0 } }] },
  // Test jumps out of the fight, from each part of it, leave none of it behind and can go back in.
  { name: 'jump-out-of-fight', seed: 21, frames: 3600, steps: [
    jump(5, 8), { at: 200, expect: { phase: 'anchors', world: 'Crucible' } },
    jump(201, 2), { at: 260, expect: { phase: 'off', world: 'Halo' } },
    jump(261, 9), { at: 300, expect: { phase: 'flip' } }, jump(301, 1), { at: 700, expect: { phase: 'off', world: 'Kettle', lattice: null } },
    jump(701, 9), { at: 1100, expect: { phase: 'core', world: 'Core' } }, jump(1101, 7), { at: 1110, expect: { phase: 'off', mode: 'transit', lattice: null } },
    { at: 1111, key: 'KeyR' }, jump(1200, 9), { at: 1600, skipStage: true }, jump(1650, 8), { at: 1700, expect: { phase: 'anchors', world: 'Crucible', lattice: null } },
    { at: 1701, key: 'KeyC', shift: true }, { at: 1800, expect: { phase: 'off', world: 'Crown' } }] },
  // The boss coming apart after your last ship's gone doesn't turn a lost game into a won one.
  { name: 'lost-stays-lost', seed: 22, frames: 7600, steps: [jump(5, 9), { at: 600, skipStage: true }, { at: 1000, skipStage: true }, { at: 1400, skipStage: true },
    { at: 1420, lose: 60 }, { at: 1500, expect: { phase: 'dying', state: 'gameOver', lives: 0 } }, { at: 7550, expect: { beats: 0, state: 'gameOver', lives: 0 } }] },
  // Weapons spread from their home worlds along open routes, the way they're open: into a world, not back out of it.
  { name: 'weapons-spread', seed: 23, frames: 4200, steps: [{ at: 10, expect: { offer: { blast: 1 } } }, { at: 11, open: 'Kettle>Mire' }, { at: 20, expect: { offer: { blast: 1 } } },
    { at: 21, startTransit: 'Mire' }, { at: 1500, expect: { world: 'Mire', offer: { blast: 0.5, spread: 1 } } }, { at: 1501, open: 'Mire>Halo' }, { at: 1502, startTransit: 'Halo' },
    { at: 3000, expect: { world: 'Halo', offer: { blast: 0.25, spread: 0.5, pierce: 1 } } }, { at: 3001, open: 'Mire>Vane' }, { at: 3010, expect: { offer: { blast: 0.25, spread: 0.5, pierce: 1 } } },
    { at: 3011, open: 'Vane>Mire' }, { at: 3020, expect: { offer: { blast: 0.25, spread: 0.5, seek: 0.25, pierce: 1 } } }] },
  // The Hollow has every weapon, those whose home you've been to likeliest.
  { name: 'hollow-weapons', seed: 24, frames: 400, steps: [jump(5, 4), { at: 20, expect: { world: 'Hollow', offer: { blast: 1, spread: 0.25, seek: 0.25, pierce: 0.25 } } },
    jump(21, 5), jump(200, 4), { at: 220, expect: { world: 'Hollow', offer: { blast: 1, spread: 0.25, seek: 1, pierce: 0.25 } } }] },
  // The first wave on arrival is the world's own, even with every route open. Kettle's holds off for two bars.
  { name: 'first-waves', seed: 25, frames: 2700, steps: [{ at: 230, expect: { waves: 0 } }, { at: 300, expect: { waves: 1, wing: 'raider' } },
    ...[[2, 'strafer'], [3, 'sower'], [5, 'lattice'], [6, 'warden'], [1, 'raider'], [3, 'sower'], [2, 'strafer'], [6, 'warden']].flatMap(([n, wing], i) => [
      jump(301 + i * 290, n), { at: 301 + i * 290 + 285, expect: { waves: 1, wing } }])] },
];
