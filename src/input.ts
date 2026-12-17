const BOMB_KEYS = ['Space', 'KeyK', 'KeyB'];
/** A bomb press stays queued this long, so a tap during the cooldown still drops. */
const BOMB_BUFFER_MS = 400;

/** Keys that fly the ship. Only these count as "the player is flying" for the autopilot. */
const FLY_KEYS = ['KeyA', 'KeyD', 'KeyW', 'KeyS', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ...BOMB_KEYS];

/** Keys that never count as taking control. */
const IGNORE = new Set(['MetaLeft', 'MetaRight', 'AltLeft', 'AltRight', 'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'Tab', 'CapsLock',
  // View, sound, pause and autopilot toggles: none of them is taking the controls.
  'KeyV', 'KeyM', 'KeyP', 'Pause', 'KeyO']);

const PREVENT = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']);

/** What the ship reads each frame: the keyboard, or the demo autopilot. */
export interface Controls {
  readonly steer: number;
  readonly climb: number;
  readonly fire: boolean;
  readonly bomb: boolean;
}

export class Input implements Controls {
  private down = new Set<string>();
  private bombAt = -Infinity;
  /** Every fresh key press (not auto-repeat). Touch controls report 'Touch' and 'TouchFullscreen'. */
  onPress?: (code: string) => void;
  /** Analogue stick from the touch controls, -1..1 each (climb: +1 climbs). */
  touchSteer = 0;
  touchClimb = 0;
  /** A finger is on the screen. */
  touching = false;
  /** The autopilot is flying (set by the game): the touch that takes over shouldn't also bomb. */
  autopilot = false;
  /** Trackpad stick (pointer lock), -1..1 each (climb: +1 climbs), and when it last moved. */
  mouseSteer = 0;
  mouseClimb = 0;
  mouseMovedAt = -Infinity;
  /** Gamepad stick/d-pad, -1..1 each (climb: +1 climbs), and whether anything on a pad is pushed. */
  padSteer = 0;
  padClimb = 0;
  padHeld = false;
  /** Gamepad connected or disconnected: a line for the HUD. */
  onPad?: (text: string) => void;
  /** Re-centre the trackpad stick (set by the mouse module). */
  resetMouse = () => {};
  /** Any key held or finger down: the player is flying, so the autopilot stays off. */
  get active() {
    return this.touching || this.padHeld || performance.now() - this.mouseMovedAt < 150 || FLY_KEYS.some((k) => this.down.has(k));
  }
  /** A touch bomb (tap): queue a drop exactly like a key press. */
  pressBomb() {
    this.bombAt = performance.now();
  }

  constructor() {
    addEventListener('keydown', (e) => {
      if (PREVENT.has(e.code)) e.preventDefault();
      this.down.add(e.code);
      // Modifiers and Tab come with switching windows (Cmd-Tab, Alt-Tab); they don't take control.
      if (!e.repeat && !e.metaKey && !e.altKey && !e.ctrlKey && !IGNORE.has(e.code)) this.onPress?.(e.code);
      if (!e.repeat && BOMB_KEYS.includes(e.code)) this.bombAt = performance.now();
    });
    addEventListener('keyup', (e) => this.down.delete(e.code));
    // Browsers drop keyups across focus/fullscreen changes (and while Cmd is held on macOS); a key stuck
    // "down" would keep the autopilot off forever, so forget held keys whenever that can happen.
    addEventListener('blur', () => this.down.clear());
    document.addEventListener('visibilitychange', () => this.down.clear());
    document.addEventListener('fullscreenchange', () => this.down.clear());
    addEventListener('keydown', (e) => { if (e.metaKey) this.down.clear(); });
  }

  has(...codes: string[]) {
    return codes.some((c) => this.down.has(c));
  }
  private axis(pos: string[], neg: string[]) {
    return (this.has(...pos) ? 1 : 0) - (this.has(...neg) ? 1 : 0);
  }
  get steer() { return clamp1(this.axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']) + this.touchSteer + this.mouseSteer + this.padSteer); }
  /** Flight-stick style everywhere: pull back (S/down) to climb, push forward (W/up) to dive. */
  get climb() { return clamp1(this.axis(['KeyS', 'ArrowDown'], ['KeyW', 'ArrowUp']) + this.touchClimb + this.mouseClimb + this.padClimb); }
  /** Auto fire: always shooting. */
  get fire() { return true; }
  /** One bomb per press: true once for a recent press, then consumed. Read it only when a bomb can drop. */
  get bomb() {
    const fresh = performance.now() - this.bombAt < BOMB_BUFFER_MS;
    this.bombAt = -Infinity;
    return fresh;
  }
}

const clamp1 = (v: number) => Math.max(-1, Math.min(1, v));
