import type { Audio } from './audio';

/**
 * Sound button (top centre, beside fullscreen) and its panel: effects and music, each with an on/off
 * and a level. Touches here don't fly the ship (touch.ts and mouse.ts skip anything inside #snd).
 */
export function setupSoundPanel(audio: Audio) {
  const el = document.createElement('div');
  el.id = 'snd';
  el.innerHTML = `
    <div class="btn">♪</div>
    <div class="pane">
      <div class="row" data-k="sfx"><span class="tog">FX</span><input type="range" min="0" max="1" step="0.05"></div>
      <div class="row" data-k="music"><span class="tog">MUSIC</span><input type="range" min="0" max="1" step="0.05"></div>
    </div>`;
  document.body.appendChild(el);
  const s = audio.settings;
  const btn = el.querySelector<HTMLDivElement>('.btn')!;
  const sync = () => {
    for (const row of el.querySelectorAll<HTMLDivElement>('.row')) {
      const k = row.dataset.k as 'sfx' | 'music';
      row.classList.toggle('off', !s[`${k}On`]);
      row.querySelector('input')!.value = String(s[`${k}Vol`]);
    }
    btn.classList.toggle('off', !s.sfxOn && !s.musicOn);
  };
  btn.addEventListener('click', () => el.classList.toggle('open'));
  for (const row of el.querySelectorAll<HTMLDivElement>('.row')) {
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
    if (e.code !== 'KeyM') return;
    s.musicOn = !s.musicOn;
    audio.apply();
    sync();
  });
  sync();
}
