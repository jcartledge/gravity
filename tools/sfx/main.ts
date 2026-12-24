// The sfx lab: every sound the game plays, through the game's own Audio (same mix, effects and
// limiter), with its variations, and a fine / change verdict per sound for a review.
import { Audio } from '../../src/audio';
import { Music, type TrackName } from '../../src/music';

const audio = new Audio();
let music: Music | null = null;
audio.onStart = () => { music = new Music(audio); music.energy = 0.5; };

/** Wait (for sequences). */
const wait = (s: number) => new Promise((r) => setTimeout(r, s * 1000));
/** Run `fn` every frame for `dur` seconds with k going 0 → 1. */
function ramp(dur: number, fn: (k: number) => void, done?: () => void) {
  const t0 = performance.now();
  const step = () => {
    const k = Math.min(1, (performance.now() - t0) / (dur * 1000));
    fn(k);
    if (k < 1) requestAnimationFrame(step);
    else done?.();
  };
  requestAnimationFrame(step);
}

type Variant = [string, () => void | Promise<void>];
interface Sfx { id: string; name: string; when: string; vars: Variant[] }
interface Group { title: string; items: Sfx[] }

const GROUPS: Group[] = [
  { title: 'Combat', items: [
    { id: 'kill', name: 'Kill', when: 'An enemy or structure destroyed. Bigger things are deeper; quick chains (combo) step up in pitch.', vars: [
      ['splitter shard', () => audio.kill(0.1, 0)],
      ['drone / lancer / dasher', () => audio.kill(0.15, 0)],
      ['spinner / splitter / minelayer', () => audio.kill(0.35, 0)],
      ['turret', () => audio.kill(0.45, 0)],
      ['flak / cache', () => audio.kill(0.6, 0)],
      ['core vent', () => audio.kill(1, 0)],
      ['combo chain ×6', async () => { for (let i = 0; i < 6; i++) { audio.kill(0.15, i); await wait(0.25); } }],
      ['far off', () => audio.kill(0.35, 0, { far: 0.8, gain: 0.6 })],
    ] },
    { id: 'rockBoom', name: 'Tunnel rock', when: 'A rock blown up in a warp or the slide: a muffled thud.', vars: [
      ['small', () => audio.rockBoom(0.15)],
      ['big', () => audio.rockBoom(0.5)],
    ] },
    { id: 'tick', name: 'Tick', when: 'Your shot lands on something that doesn\'t die yet.', vars: [
      ['one', () => audio.tick()],
      ['burst of hits', async () => { for (let i = 0; i < 6; i++) { audio.tick({ pan: (i % 2 ? 0.3 : -0.3) }); await wait(0.09); } }],
    ] },
    { id: 'enemyShot', name: 'Enemy shot', when: 'An enemy or turret fires. Orbs are the slower shots that burst into rings.', vars: [
      ['bullet', () => audio.enemyShot(false)],
      ['orb', () => audio.enemyShot(true)],
      ['turret volley', async () => { for (let i = 0; i < 4; i++) { audio.enemyShot(false, { pan: 0.4 }); await wait(0.15); } }],
    ] },
    { id: 'orbBurst', name: 'Orb burst', when: 'An orb bursting into its ring of bullets.', vars: [['burst', () => audio.orbBurst()]] },
    { id: 'missile', name: 'Missile', when: 'A seek pod launching a homing missile (pods pan it left or right).', vars: [
      ['one', () => audio.missile()],
      ['two pods', async () => { audio.missile({ pan: -0.4 }); await wait(0.25); audio.missile({ pan: 0.4 }); }],
    ] },
    { id: 'hurt', name: 'Hurt', when: 'You get hit. With powerups, the newest one is lost (light); with none, the hull takes it (harsh).', vars: [
      ['powerup lost', () => audio.hurt(false)],
      ['hull hit', () => audio.hurt(true)],
    ] },
    { id: 'shipLost', name: 'Ship lost', when: 'Hull gone: the ship breaks up. The last one is longer (game over).', vars: [
      ['ship lost', () => audio.shipLost(false)],
      ['last ship', () => audio.shipLost(true)],
    ] },
    { id: 'pickup', name: 'Pickup', when: 'Collecting a drop. Each kind has its own arpeggio.', vars: [
      ['spread', () => audio.pickup('spread')],
      ['seek', () => audio.pickup('seek')],
      ['blast', () => audio.pickup('blast')],
      ['pierce', () => audio.pickup('pierce')],
      ['hull repair', () => audio.pickup('hull')],
      ['bombs', () => audio.pickup('bomb')],
    ] },
  ] },
  { title: 'Bombs, keys and shields', items: [
    { id: 'bombDrop', name: 'Bomb drop', when: 'Bomb away: a falling whistle as long as the fall.', vars: [
      ['low (short fall)', () => audio.bombDrop(0.6)],
      ['high (long fall)', () => audio.bombDrop(1.4)],
    ] },
    { id: 'bombBoom', name: 'Bomb blast', when: 'The bomb landing.', vars: [
      ['drop and blast', async () => { audio.bombDrop(0.8); await wait(0.8); audio.bombBoom(); }],
      ['blast only', () => audio.bombBoom()],
    ] },
    { id: 'shield', name: 'Shield hit', when: 'Shots or a bomb hitting a key\'s shield dome: a glassy ping.', vars: [
      ['shot', () => audio.shield(0.45)],
      ['shots, rapid', async () => { for (let i = 0; i < 6; i++) { audio.shield(0.45); await wait(0.1); } }],
      ['bomb', () => audio.shield(1)],
    ] },
    { id: 'shatter', name: 'Shield down', when: 'A key\'s shield breaking (last guard killed). Also under the Crown arming.', vars: [['shatter', () => audio.shatter()]] },
    { id: 'bigBoom', name: 'Big boom', when: 'A key, the master key, an anchor or a vent going up; and stage clear. The chord differs.', vars: [
      ['key', () => audio.bigBoom({}, [220, 261.6, 329.6, 392])],
      ['anchor / vent', () => audio.bigBoom({}, [146.8, 174.6, 220, 261.6])],
      ['stage clear', () => audio.bigBoom({}, [261.6, 329.6, 392, 493.9])],
    ] },
    { id: 'swell', name: 'Swell', when: 'A Crown beacon lighting as a route opens (each a step higher); the Crown arming (low, long).', vars: [
      ['beacon 1', () => audio.swell(220)],
      ['beacons 1–4', async () => { for (let i = 0; i < 4; i++) { audio.swell(220 * Math.pow(2, i / 12)); await wait(0.7); } }],
      ['Crown armed', () => { audio.shatter(); audio.swell(110, 2.5); }],
    ] },
  ] },
  { title: 'Travel', items: [
    { id: 'gate', name: 'Ring gate', when: 'Flying through a ring on a warp rail: climbs with the streak.', vars: [
      ['one', () => audio.gate(0)],
      ['streak of 8', async () => { for (let i = 0; i < 8; i++) { audio.gate(i); await wait(0.45); } }],
    ] },
    { id: 'pull', name: 'Warp pull', when: 'Approaching an open warp gate: a hum that rises, brightens and throbs faster as you close in.', vars: [
      ['approach (4s)', () => ramp(4, (k) => audio.pull(k), () => audio.pull(0))],
      ['approach and back off', () => ramp(6, (k) => audio.pull(Math.sin(k * Math.PI)), () => audio.pull(0))],
    ] },
    { id: 'windowIn', name: 'Gate window', when: 'Crossing into a gate\'s launch window (the ripple on the ground).', vars: [['cross', () => audio.windowIn()]] },
    { id: 'launch', name: 'Launch', when: 'Launching into a warp, or dropping through a hole.', vars: [
      ['launch', () => audio.launch()],
      ['pull → window → launch', () => ramp(3, (k) => audio.pull(k), async () => { audio.windowIn(); await wait(0.6); audio.pull(0); audio.launch(); })],
    ] },
    { id: 'punch', name: 'Shell punch', when: 'Breaking through a world\'s shell (into a hollow world, or out of one).', vars: [
      ['small', () => audio.punch(false)],
      ['big', () => audio.punch(true)],
    ] },
    { id: 'capture', name: 'Arrival', when: 'The run-in to the next world (reverse whoosh), then captured by it.', vars: [
      ['run-in and capture', async () => { audio.captureIn(1.6); await wait(1.6); audio.capture(); }],
      ['capture only', () => audio.capture()],
    ] },
  ] },
  { title: 'Crucible fight', items: [
    { id: 'strike', name: 'Strike', when: 'The Crucible calling a strike down on your path: a whine climbing, then the hit.', vars: [
      ['strike', async () => { audio.strikeCharge(1.4); await wait(1.4); audio.strikeLand(); }],
      ['line of three', async () => { audio.strikeCharge(1.2); await wait(1.2); audio.strikeLand(); await wait(0.4); audio.strikeLand({ pan: 0.3 }); await wait(0.4); audio.strikeLand({ pan: -0.3 }); }],
    ] },
    { id: 'bossHit', name: 'Boss hit', when: 'Shots biting into an anchor or one of the Lattice\'s open weak points. Climbs as the part gives.', vars: [
      ['arm / node, worn down', async () => { for (let i = 0; i < 20; i++) { audio.bossHit(i / 20, false); await wait(0.08); } }],
      ['core, worn down', async () => { for (let i = 0; i < 20; i++) { audio.bossHit(i / 20, true); await wait(0.08); } }],
    ] },
    { id: 'lance', name: 'Lance', when: 'The core\'s attack: charge, lock, land; or broken off by hitting the core.', vars: [
      ['lands', async () => { audio.strikeCharge(3.1); await wait(1.95); audio.lanceLock(); await wait(1.15); audio.strikeLand(); }],
      ['staggered', async () => { audio.strikeCharge(3.1); await wait(1.4); audio.lensCrack(0); await wait(0.4); audio.lensCrack(1); await wait(0.4); audio.chargeCut(); audio.stagger(); }],
    ] },
    { id: 'riser', name: 'Core riser', when: 'The Crucible flipping inside out to show the core (4.5s).', vars: [['riser', () => audio.riser(4.5)]] },
  ] },
];

// ---- verdicts, kept between visits
type Verdict = { v: 'ok' | 'change' | ''; note: string };
const KEY = 'gravity-sfx-lab';
const saved: Record<string, Verdict> = JSON.parse(localStorage.getItem(KEY) ?? '{}');
const save = () => localStorage.setItem(KEY, JSON.stringify(saved));

const list = document.getElementById('list')!;
const count = document.getElementById('count')!;
const all = GROUPS.flatMap((g) => g.items);
const tally = () => {
  const done = all.filter((s) => saved[s.id]?.v).length;
  const ch = all.filter((s) => saved[s.id]?.v === 'change').length;
  count.textContent = `${done}/${all.length} reviewed · ${ch} to change`;
};

for (const g of GROUPS) {
  const h = document.createElement('h2');
  h.textContent = g.title;
  list.appendChild(h);
  for (const s of g.items) {
    const el = document.createElement('div');
    el.className = 'sfx';
    el.innerHTML = `<div class="name"></div><div class="when"></div><div class="vars"></div>
      <div class="verdict"><button class="ok">fine</button><button class="change">change</button></div>
      <textarea class="note" placeholder="What's wrong / what it should be like, and which variant"></textarea>`;
    el.querySelector('.name')!.textContent = s.name;
    el.querySelector('.when')!.textContent = s.when;
    const vars = el.querySelector('.vars')!;
    for (const [label, fn] of s.vars) {
      const b = document.createElement('button');
      b.textContent = '▶ ' + label;
      b.addEventListener('click', () => {
        void audio.ctx?.resume();
        b.classList.add('on');
        setTimeout(() => b.classList.remove('on'), 250);
        // The first tap starts the audio (it listens for the gesture too); give it a moment.
        if (!audio.running) setTimeout(() => void fn(), 150);
        else void fn();
      });
      vars.appendChild(b);
    }
    const v = (saved[s.id] ??= { v: '', note: '' });
    const note = el.querySelector<HTMLTextAreaElement>('.note')!;
    note.value = v.note;
    const show = () => { el.classList.toggle('ok', v.v === 'ok'); el.classList.toggle('change', v.v === 'change'); tally(); };
    for (const k of ['ok', 'change'] as const) {
      el.querySelector(`.verdict .${k}`)!.addEventListener('click', () => {
        v.v = v.v === k ? '' : k;
        save();
        show();
        if (v.v === 'change') note.focus();
      });
    }
    note.addEventListener('input', () => { v.note = note.value; save(); });
    show();
    list.appendChild(el);
  }
}

// ---- music bed
const bed = document.getElementById('bed') as HTMLSelectElement;
bed.addEventListener('change', () => {
  const go = () => {
    if (!music) return;
    if (bed.value) { audio.settings.musicOn = true; audio.apply(); music.play(bed.value as TrackName, true); }
    else { audio.settings.musicOn = false; audio.apply(); }
  };
  if (!audio.running) setTimeout(go, 200);
  else go();
});

// ---- review out
document.getElementById('copy')!.addEventListener('click', async () => {
  const ok = all.filter((s) => saved[s.id]?.v === 'ok').map((s) => s.name);
  const ch = all.filter((s) => saved[s.id]?.v === 'change');
  const left = all.filter((s) => !saved[s.id]?.v).map((s) => s.name);
  const txt = [
    'SFX review',
    ch.length ? 'Change:\n' + ch.map((s) => `- ${s.name}: ${saved[s.id].note.trim() || '(no note)'}`).join('\n') : 'Change: none',
    ok.length ? 'Fine: ' + ok.join(', ') : '',
    left.length ? 'Not reviewed: ' + left.join(', ') : '',
  ].filter(Boolean).join('\n\n');
  const out = document.getElementById('out') as HTMLTextAreaElement;
  out.style.display = 'block';
  out.value = txt;
  out.select();
  try { await navigator.clipboard.writeText(txt); } catch { /* selected for copying by hand */ }
});
