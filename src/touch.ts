import type { Input } from './input';

/** Drag this far (px) from where your thumb landed for full deflection. */
const STICK_R = 56;
/** Inside this fraction of full deflection the stick reads zero, so a resting thumb doesn't drift. */
const DEAD = 0.12;
/** A touch shorter than this (ms) that strays less than TAP_MOVE (px) is a tap: a bomb. */
const TAP_MS = 300;
const TAP_MOVE = 12;

/**
 * Touch controls, shown the first time the screen is touched:
 *  - a floating stick: put a thumb down anywhere and drag (x steers; pull back to climb, push forward to
 *    dive);
 *  - tap to bomb: a quick tap anywhere, or a second finger while the first steers (that one drops at once).
 * (Pause and fullscreen live with the other buttons, in soundpanel.ts.)
 * Fire is automatic, as on the keyboard. Writes into Input, so the game reads keys and touch the same way.
 */
export function setupTouch(input: Input) {
  const layer = document.createElement('div');
  layer.id = 'touch';
  layer.innerHTML = `<div class="stick"><div class="knob"></div></div>`;
  document.body.appendChild(layer);
  const stick = layer.querySelector<HTMLDivElement>('.stick')!;
  const knob = layer.querySelector<HTMLDivElement>('.knob')!;

  let stickId: number | null = null;
  let ox = 0, oy = 0;
  /** The stick touch so far: when it landed, how far it has strayed, and whether it may still be a tap. */
  let downAt = 0, stray = 0, tap = false;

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
      // A touch that takes the controls back from the autopilot is just that, not a bomb.
      const takingOver = input.autopilot;
      input.touching = true;
      for (const t of Array.from(e.changedTouches)) {
        input.onPress?.('Touch');
        if (stickId === null) {
          stickId = t.identifier;
          ox = t.clientX;
          oy = t.clientY;
          downAt = e.timeStamp; // when the finger landed, not when a busy frame let us hear of it
          stray = 0;
          tap = !takingOver;
          stick.style.left = `${ox}px`;
          stick.style.top = `${oy}px`;
          stick.classList.add('on');
          setStick(0, 0);
        } else if (!takingOver) input.pressBomb(); // a second finger while steering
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
        if (t.identifier !== stickId) continue;
        stray = Math.max(stray, Math.hypot(t.clientX - ox, t.clientY - oy));
        setStick(t.clientX - ox, t.clientY - oy);
      }
      e.preventDefault();
    },
    { passive: false },
  );
  const end = (e: TouchEvent) => {
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier !== stickId) continue;
      if (e.type === 'touchend' && tap && stray < TAP_MOVE && e.timeStamp - downAt < TAP_MS) input.pressBomb();
      releaseStick();
    }
    if (e.touches.length === 0) input.touching = false;
  };
  addEventListener('touchend', end);
  addEventListener('touchcancel', end);
  addEventListener('blur', () => {
    releaseStick();
    input.touching = false;
  });
}
