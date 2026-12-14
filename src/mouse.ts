import type { Input } from './input';

/** Trackpad travel (px of pointer movement) for full deflection. */
const STICK_R = 40;
/** Inside this fraction of full deflection the stick reads zero. */
const DEAD = 0.1;
/**
 * A browser can't see a finger lift off a trackpad, so "released" means the pointer has rested for
 * RETURN_DELAY ms; the stick then eases back to centre at RETURN_RATE (1/s).
 */
const RETURN_RATE = 4.5;
const RETURN_DELAY = 80;
/** A click shorter than this (ms) that moves less than TAP_MOVE (px) is a tap: it drops a bomb. Anything
 *  longer is a hold, which pins the stick where it is until you let go. */
const TAP_MS = 220;
const TAP_MOVE = 6;
/** Drawn knob travel on screen (px), independent of STICK_R. */
const DRAW_R = 40;

/**
 * Trackpad/mouse stick. Click the game to capture the pointer; from then on pointer movement pushes a
 * virtual stick (shown low in the middle of the screen) that drifts back to centre once you stop moving:
 * sideways steers, pull back (move down) climbs, push forward dives.
 *  - tap: bomb.
 *  - click and hold: the stick stays put while the click is down (a resting finger is invisible to the
 *    browser; a held click isn't), for a long bank. Let go any time and carry on moving.
 *  - force click while holding (Safari): bomb without letting go.
 * Esc lets go of the pointer.
 */
export function setupMouse(input: Input) {
  const el = document.createElement('div');
  el.id = 'mstick';
  el.innerHTML = '<div class="knob"></div><div class="hint">tap bomb &middot; click-hold to hold &middot; esc release</div>';
  document.body.appendChild(el);
  const knob = el.querySelector<HTMLDivElement>('.knob')!;
  const canvas = () => document.querySelector('canvas');

  let x = 0, y = 0;
  let held = false, downAt = 0, travel = 0, forced = false;
  const locked = () => document.pointerLockElement === canvas();
  const shape = (v: number) => {
    const a = Math.abs(v) / STICK_R;
    if (a < DEAD) return 0;
    return Math.sign(v) * Math.min(1, (a - DEAD) / (1 - DEAD));
  };
  const apply = () => {
    knob.style.transform = `translate(${(x / STICK_R) * DRAW_R}px, ${(y / STICK_R) * DRAW_R}px)`;
    input.mouseSteer = shape(x);
    input.mouseClimb = shape(y);
  };
  input.resetMouse = () => {
    x = y = 0;
    apply();
  };

  // The click that brings the page into focus is just that: it doesn't capture the trackpad.
  let focusAt = -Infinity;
  addEventListener('focus', () => (focusAt = performance.now()));
  addEventListener('mousedown', (e) => {
    if (e.button !== 0 || document.body.classList.contains('touch') || (e.target as Element).closest?.('#snd')) return;
    if (!locked()) {
      if (!document.hasFocus() || performance.now() - focusAt < 300) return;
      // First click only captures the pointer; it doesn't drop a bomb. Some embedded views refuse
      // pointer lock; then the trackpad stick just isn't available.
      // It doesn't take control either: refocusing the window with a click shouldn't stop the autopilot.
      Promise.resolve(canvas()?.requestPointerLock()).catch(() => {});
      return;
    }
    held = true;
    downAt = performance.now();
    travel = 0;
    forced = false;
    input.onPress?.('Mouse');
  });
  addEventListener('mouseup', (e) => {
    if (e.button !== 0 || !held) return;
    held = false;
    // Releasing a hold carries on the gesture: the drift waits as if you'd just moved.
    input.mouseMovedAt = performance.now();
    if (!forced && performance.now() - downAt < TAP_MS && travel < TAP_MOVE) input.pressBomb();
  });
  // Force click (Safari, Force Touch trackpads): bomb while holding. Suppress the system's own
  // force-click actions (look up, previews) while the pointer is captured.
  addEventListener('webkitmouseforcewillbegin', (e) => {
    if (locked()) e.preventDefault();
  });
  addEventListener('webkitmouseforcedown', () => {
    if (!locked() || !held) return;
    forced = true;
    input.pressBomb();
  });
  addEventListener('mousemove', (e) => {
    if (!locked()) return;
    x += e.movementX;
    y += e.movementY;
    if (held) travel += Math.abs(e.movementX) + Math.abs(e.movementY);
    const len = Math.hypot(x, y);
    if (len > STICK_R) (x *= STICK_R / len), (y *= STICK_R / len);
    apply();
    input.mouseMovedAt = performance.now();
  });

  // Drift back to centre when the pointer rests.
  let last = performance.now();
  const tick = (now: number) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (held) input.mouseMovedAt = now; // holding counts as flying: no drift, no autopilot
    else if (locked() && (x || y) && now - input.mouseMovedAt > RETURN_DELAY) {
      const k = Math.exp(-RETURN_RATE * dt);
      x *= k;
      y *= k;
      if (Math.hypot(x, y) < 0.5) x = y = 0;
      apply();
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  // Esc lets go of the trackpad, and only that. In fullscreen a browser would take Esc to leave fullscreen
  // too; where it can (Chrome, Edge), claim the key, so leaving takes a long press instead.
  type KB = { lock?: (keys: string[]) => Promise<void>; unlock?: () => void };
  const kb = (navigator as Navigator & { keyboard?: KB }).keyboard;
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement) kb?.lock?.(['Escape']).catch(() => {});
    else kb?.unlock?.();
  });
  addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && locked()) document.exitPointerLock();
  });

  document.addEventListener('pointerlockchange', () => {
    held = false;
    el.classList.toggle('on', locked());
    input.resetMouse();
  });
}
