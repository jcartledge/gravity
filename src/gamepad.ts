import type { Input } from './input';

/** Stick dead zone; travel past it is rescaled to the full 0..1 range. */
const DEAD = 0.18;
/** Standard-mapping buttons that drop a bomb: A, B, X, Y, LT, RT. */
const BOMB_BUTTONS = [0, 1, 2, 3, 6, 7];
/**
 * Bumpers (LB, RB): switch camera. Not flying, so they don't take control from the autopilot. Non-standard
 * pads (Switch-style and generic DirectInput layouts) put their shoulder buttons on 4 and 5 as well.
 */
const CAMERA_BUTTONS = [4, 5];
/** Start (+ on Switch-style pads): pause. Same index on standard and the common non-standard layouts. */
const PAUSE_BUTTON = 9;
/** Select (− on Switch-style pads): autopilot on or off. */
const AUTO_BUTTON = 8;
/** D-pad: up, down, left, right. */
const DPAD = [12, 13, 14, 15];

const shape = (v: number) => {
  const a = Math.abs(v);
  return a < DEAD ? 0 : Math.sign(v) * Math.min(1, (a - DEAD) / (1 - DEAD));
};

/**
 * Non-standard pads often report the d-pad as one "hat" axis: -1 is up, stepping 2/7 per 45° clockwise,
 * and anything past 1 (typically 1.29) is centred. Returns [x, y] with y +1 down.
 */
function hat(v: number): [number, number] {
  if (v === undefined || Math.abs(v) > 1.05) return [0, 0];
  const a = (Math.round((v + 1) * 3.5) % 8) * (Math.PI / 4);
  return [Math.round(Math.sin(a)), Math.round(-Math.cos(a))];
}

/**
 * Gamepads (standard mapping): either stick or the d-pad flies (pull back to climb, like the keyboard),
 * any face button or trigger bombs, the bumpers switch camera. Polled every frame; the browser only exposes a pad after
 * one of its buttons has been pressed.
 */
export function setupGamepad(input: Input) {
  if (!('getGamepads' in navigator)) return;
  const was: boolean[] = [];
  addEventListener('gamepadconnected', (e) => input.onPad?.(`gamepad connected · ${e.gamepad.id.slice(0, 40)}`));
  addEventListener('gamepaddisconnected', () => input.onPad?.('gamepad disconnected'));

  const tick = () => {
    requestAnimationFrame(tick);
    let steer = 0;
    let climb = 0;
    let held = false;
    for (const pad of navigator.getGamepads()) {
      if (!pad || !pad.connected) continue;
      const ax = pad.axes;
      const std = pad.mapping === 'standard';
      const lx = shape(ax[0] ?? 0), ly = shape(ax[1] ?? 0);
      // Non-standard: the right stick's axes vary by pad (and triggers can sit at -1), so use only the left.
      const rx = std ? shape(ax[2] ?? 0) : 0, ry = std ? shape(ax[3] ?? 0) : 0;
      // Whichever stick is pushed further wins, so a resting stick doesn't dilute the other.
      const sx = Math.abs(lx) >= Math.abs(rx) ? lx : rx;
      const sy = Math.abs(ly) >= Math.abs(ry) ? ly : ry;
      const b = pad.buttons;
      const on = (i: number) => !!b[i] && (b[i].pressed || b[i].value > 0.5);
      let dx = 0, dy = 0;
      if (std) {
        dx = (on(DPAD[3]) ? 1 : 0) - (on(DPAD[2]) ? 1 : 0);
        dy = (on(DPAD[1]) ? 1 : 0) - (on(DPAD[0]) ? 1 : 0);
      } else {
        // Hat switch: usually the last axis.
        [dx, dy] = hat(ax[ax.length - 1]);
      }
      steer += dx || sx;
      // Stick y is +1 pulled back (down): pull back to climb.
      climb += dy || sy;
      if (steer !== 0 || climb !== 0) held = true;

      for (let i = 0; i < b.length; i++) {
        const key = pad.index * 32 + i;
        const now = on(i);
        const cam = CAMERA_BUTTONS.includes(i);
        const pause = i === PAUSE_BUTTON;
        const auto = i === AUTO_BUTTON;
        if (now && !cam && !pause && !auto) held = true;
        if (now && !was[key] && pause) dispatchEvent(new Event('gravity:pause'));
        else if (now && !was[key] && auto) dispatchEvent(new Event('gravity:autopilot'));
        else if (now && !was[key] && cam) dispatchEvent(new Event('gravity:camera'));
        else if (now && !was[key]) {
          // Non-standard layouts: any other button bombs (we can't tell which are face buttons).
          if (!std || BOMB_BUTTONS.includes(i)) input.pressBomb();
          input.onPress?.(`Pad${i}`);
        }
        was[key] = now;
      }
    }
    input.padSteer = Math.max(-1, Math.min(1, steer));
    input.padClimb = Math.max(-1, Math.min(1, climb));
    input.padHeld = held;
  };
  requestAnimationFrame(tick);
}
