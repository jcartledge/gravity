// The voice lab: every radio line, playable through the game's own voice chain, with editable
// spelling and phonemes, for working out pronunciation fixes (SAY and WORDS in src/radio.ts). Each
// line starts from how the game says it now; changes are listed against that.
import { Radio, phonemes } from '../../src/radio';
import type { Audio } from '../../src/audio';

const worlds = ['Kettle', 'Halo', 'Mire', 'Vane', 'Crown', 'Hollow', 'Crucible', 'Core'];
const LINES = [
  ...worlds,
  ...['Kettle', 'Halo', 'Mire', 'Vane', 'Crown'].map((w) => `${w} open.`),
  ...['Kettle', 'Halo', 'Mire', 'Vane', 'Crown'].map((w) => `${w} shield down.`),
  'Hull critical.',
  'No bombs.',
  'Crown armed. Bomb the master key.',
  'Final gate.',
  'Crucible. Break the anchors.',
  'Core. Hit the vents.',
  'Stage clear.',
  'Game over.',
  'Hull damage.',
  'Hull breach.',
  'Hull repaired.',
  ...['Spread', 'Seek', 'Blast', 'Pierce'].flatMap((m) => [`${m} one.`, `${m} lost.`]),
  'Spread two.', 'Spread three.', 'Spread four.', 'Spread five.', 'Spread six.',
  'Plus one bomb.', 'Plus two bombs.', 'Plus three bombs.',
];

const toPh = (t: string) => phonemes(t).trim();

let radio: Radio | null = null;
let ctx: AudioContext | null = null;
function setup() {
  if (radio) return radio;
  ctx = new AudioContext();
  // A stand-in for the game's mixer: sfx, room and reverb sends into a lifted master.
  const master = ctx.createGain();
  master.gain.value = 3;
  const comp = ctx.createDynamicsCompressor();
  master.connect(comp).connect(ctx.destination);
  const verb = ctx.createConvolver();
  const len = Math.floor(ctx.sampleRate * 2.4);
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
  }
  verb.buffer = ir;
  const verbIn = ctx.createGain();
  verbIn.gain.value = 0.3;
  verbIn.connect(verb).connect(master);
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
  roomIn.connect(room).connect(master);
  const fake = { ctx, sfx: master, room: roomIn, verb: verbIn, running: true, settings: { sfxOn: true } };
  radio = new Radio(fake as unknown as Audio);
  return radio;
}

interface Row { line: string; text: HTMLInputElement; ph: HTMLInputElement; el: HTMLElement; base: string }
const rows: Row[] = [];
const host = document.getElementById('rows')!;

for (const line of LINES) {
  const el = document.createElement('div');
  el.className = 'row';
  el.innerHTML = `<button class="play" title="Play">▶</button><div class="line"></div>
    <label><span>spelling</span><input class="text"></label>
    <label><span>phonemes</span><input class="ph"><button class="reset" title="Back to the original">reset</button></label>`;
  el.querySelector('.line')!.textContent = line;
  const text = el.querySelector<HTMLInputElement>('.text')!;
  const ph = el.querySelector<HTMLInputElement>('.ph')!;
  const base = toPh(line);
  text.value = line;
  ph.value = base;
  const row: Row = { line, text, ph, el, base };
  const mark = () => el.classList.toggle('changed', ph.value.trim() !== base);
  text.addEventListener('input', () => { ph.value = toPh(text.value); mark(); });
  ph.addEventListener('input', mark);
  for (const i of [text, ph]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') play(row); });
  el.querySelector('.play')!.addEventListener('click', () => play(row));
  el.querySelector('.reset')!.addEventListener('click', () => { text.value = line; ph.value = base; mark(); });
  mark();
  rows.push(row);
  host.appendChild(el);
}

function play(r: Row) {
  const radio = setup();
  void ctx!.resume();
  const hull = Number((document.getElementById('hull') as HTMLSelectElement).value);
  return radio.preview(r.ph.value.trim(), true, 1 - hull / 3);
}

document.getElementById('all')!.addEventListener('click', async () => {
  for (const r of rows) {
    const d = play(r);
    await new Promise((res) => setTimeout(res, (d + 0.9) * 1000));
  }
});

document.getElementById('copy')!.addEventListener('click', async () => {
  const changed = rows.filter((r) => r.ph.value.trim() !== r.base);
  const lines = changed.map((r) => {
    const spelled = r.text.value !== r.line ? `  (spelled "${r.text.value}")` : '';
    return `${r.line} → ${r.ph.value.trim()}${spelled}`;
  });
  const txt = lines.length ? `Voice fixes:\n${lines.join('\n')}` : 'Voice fixes: none';
  const out = document.getElementById('out') as HTMLTextAreaElement;
  out.style.display = 'block';
  out.value = txt;
  out.select();
  try { await navigator.clipboard.writeText(txt); } catch { /* the box is selected to copy by hand */ }
});
