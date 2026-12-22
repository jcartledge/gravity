import type { Audio } from './audio';
import { canFullscreen, toggleFullscreen } from './fullscreen';
import { saveTuning, TUNE, TUNE_LABELS, type Tuning } from './tuning';

/**
 * The button row, top left: camera, sound (with its panel: effects and music, each with an on/off and a
 * level), pause (touch screens only) and fullscreen. Touches here don't fly the ship (touch.ts and mouse.ts skip anything inside #snd).
 */
export function setupSoundPanel(audio: Audio, camera?: { get: () => boolean; toggle: () => void }) {
  const el = document.createElement('div');
  el.id = 'snd';
  el.innerHTML = `
    <div class="btn cam" title="camera (V)"></div>
    <div class="btn snd" title="sound (M)">♪</div>
    <div class="btn pause" title="pause (P)">❚❚</div>
    <div class="btn fs" title="fullscreen (F)">⛶</div>
    <div class="pane">
      <div class="row" data-k="sfx"><span class="tog">FX</span><input type="range" min="0" max="1" step="0.05"></div>
      <div class="row" data-k="music"><span class="tog">MUSIC</span><input type="range" min="0" max="1" step="0.05"></div>
      <div class="sub">TUNING</div>
      ${Object.entries(TUNE_LABELS).map(([k, label]) => `<div class="row" data-t="${k}"><span class="tog wide">${label.toUpperCase()}</span></div>`).join('')}
    </div>`;
  document.body.appendChild(el);
  const s = audio.settings;
  const btn = el.querySelector<HTMLDivElement>('.btn.snd')!;
  // Camera: follow (behind the ship) or top-down. The icon shows the one you'd switch to.
  const cam = el.querySelector<HTMLDivElement>('.btn.cam')!;
  const camSync = () => (cam.textContent = camera?.get() ? '◢' : '◉');
  if (camera) {
    // pointerup rather than click: a tap reliably gives one, whatever the touch handlers do.
    cam.addEventListener('pointerup', () => {
      camera.toggle();
      camSync();
    });
    addEventListener('keydown', (e) => {
      if (e.code !== 'KeyV' || e.repeat) return;
      camera.toggle();
      camSync();
    });
    // Gamepad bumpers (see gamepad.ts).
    addEventListener('gravity:camera', () => {
      camera.toggle();
      camSync();
    });
    camSync();
  } else cam.remove();
  // Pause: the game shows its paused screen on #paused; the button follows it, however it was paused.
  const pause = el.querySelector<HTMLDivElement>('.btn.pause')!;
  pause.addEventListener('pointerup', () => dispatchEvent(new Event('gravity:pause')));
  const shade = document.getElementById('paused');
  if (shade) new MutationObserver(() => (pause.textContent = shade.classList.contains('on') ? '▶' : '❚❚')).observe(shade, { attributes: true, attributeFilter: ['class'] });
  const fs = el.querySelector<HTMLDivElement>('.btn.fs')!;
  if (canFullscreen()) fs.addEventListener('pointerup', () => toggleFullscreen());
  else fs.remove();
  const sync = () => {
    for (const row of el.querySelectorAll<HTMLDivElement>('.row[data-t]')) row.classList.toggle('off', !TUNE[row.dataset.t as keyof Tuning]);
    for (const row of el.querySelectorAll<HTMLDivElement>('.row[data-k]')) {
      const k = row.dataset.k as 'sfx' | 'music';
      row.classList.toggle('off', !s[`${k}On`]);
      row.querySelector('input')!.value = String(s[`${k}Vol`]);
    }
    btn.classList.toggle('off', s.muted || (!s.sfxOn && !s.musicOn));
  };
  btn.addEventListener('click', () => el.classList.toggle('open'));
  // Difficulty toggles (tuning.ts): on or off, saved, applied straight away.
  for (const row of el.querySelectorAll<HTMLDivElement>('.row[data-t]')) {
    const k = row.dataset.t as keyof Tuning;
    row.querySelector('.tog')!.addEventListener('click', () => {
      TUNE[k] = !TUNE[k];
      saveTuning();
      sync();
    });
  }
  for (const row of el.querySelectorAll<HTMLDivElement>('.row[data-k]')) {
    const k = row.dataset.k as 'sfx' | 'music';
    row.querySelector('.tog')!.addEventListener('click', () => {
      s[`${k}On`] = !s[`${k}On`];
      audio.apply();
      sync();
    });
    row.querySelector('input')!.addEventListener('input', (e) => {
      s[`${k}Vol`] = Number((e.target as HTMLInputElement).value);
      s[`${k}On`] = true;
      audio.apply();
      sync();
    });
  }
  // Tap anywhere else to close it.
  addEventListener('pointerdown', (e) => {
    if (!(e.target as Element).closest?.('#snd')) el.classList.remove('open');
  }, { capture: true });
  addEventListener('keydown', (e) => {
    if (e.code !== 'KeyM' || e.repeat) return;
    audio.toggleMute();
    sync();
  });
  sync();
}
