import type { Input } from './input';

/** Drag this far (px) from where your thumb landed for full deflection. */
const STICK_R = 56;
/** Inside this fraction of full deflection the stick reads zero, so a resting thumb doesn't drift. */
const DEAD = 0.12;

/**
 * Touch controls, shown the first time the screen is touched:
 *  - a floating stick: put a thumb down anywhere on the left of the screen and drag (x steers; pull back
 *    to climb, push forward to dive);
 *  - a bomb button on the right (any touch on the right edge strip also bombs);
 *  - a small fullscreen button.
 * Fire is automatic, as on the keyboard. Writes into Input, so the game reads keys and touch the same way.
 */
export function setupTouch(input: Input) {
  const layer = document.createElement('div');
  layer.id = 'touch';
  layer.innerHTML = `
    <div class="stick"><div class="knob"></div></div>
    <div class="bomb">BOMB</div>
    <div class="fs">⛶</div>`;
  document.body.appendChild(layer);
  const stick = layer.querySelector<HTMLDivElement>('.stick')!;
  const knob = layer.querySelector<HTMLDivElement>('.knob')!;
  const bomb = layer.querySelector<HTMLDivElement>('.bomb')!;
  const fs = layer.querySelector<HTMLDivElement>('.fs')!;
  // No fullscreen to be had (iPhone; a frame that doesn't allow it): no button, rather than a dead one.
  const d = document as Document & { webkitFullscreenEnabled?: boolean };
  if (!document.fullscreenEnabled && !d.webkitFullscreenEnabled) fs.classList.add('none');

  let stickId: number | null = null;
  let ox = 0, oy = 0;

  const enable = () => {
    if (document.body.classList.contains('touch')) return;
    document.body.classList.add('touch');
  };
  const setStick = (dx: number, dy: number) => {
    const len = Math.hypot(dx, dy);
    const k = len > STICK_R ? STICK_R / len : 1;
    knob.style.transform = `translate(${dx * k}px, ${dy * k}px)`;
    const shape = (v: number) => {
      const a = Math.abs(v) / STICK_R;
      if (a < DEAD) return 0;
      return Math.sign(v) * Math.min(1, (a - DEAD) / (1 - DEAD));
    };
    input.touchSteer = shape(dx);
    input.touchClimb = shape(dy); // pull back (drag down) to climb, push forward to dive
  };
  const releaseStick = () => {
    stickId = null;
    stick.classList.remove('on');
    input.touchSteer = input.touchClimb = 0;
  };

  addEventListener(
    'touchstart',
    (e) => {
      enable();
      if ((e.target as Element).closest?.('#snd')) return; // the sound panel takes its own touches
      input.touching = true;
      for (const t of Array.from(e.changedTouches)) {
        const el = t.target as HTMLElement;
        input.onPress?.('Touch');
        if (el === fs) {
          // Fullscreen is requested on touchend: browsers only allow it from a finger-lift.
        } else if (el === bomb || t.clientX > innerWidth * 0.82) {
          input.pressBomb();
          bomb.classList.add('on');
        } else if (stickId === null) {
          stickId = t.identifier;
          ox = t.clientX;
          oy = t.clientY;
          stick.style.left = `${ox}px`;
          stick.style.top = `${oy}px`;
          stick.classList.add('on');
          setStick(0, 0);
        }
      }
      e.preventDefault();
    },
    { passive: false },
  );
  addEventListener(
    'touchmove',
    (e) => {
      if ((e.target as Element).closest?.('#snd')) return;
      for (const t of Array.from(e.changedTouches)) {
        if (t.identifier === stickId) setStick(t.clientX - ox, t.clientY - oy);
      }
      e.preventDefault();
    },
    { passive: false },
  );
  const end = (e: TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) {
      if (e.type === 'touchend' && t.target === fs) input.onPress?.('TouchFullscreen');
      if (t.identifier === stickId) releaseStick();
    }
    if (e.touches.length === 0) {
      bomb.classList.remove('on');
      input.touching = false;
    }
  };
  addEventListener('touchend', end);
  addEventListener('touchcancel', end);
  addEventListener('blur', () => {
    releaseStick();
    input.touching = false;
  });
}
