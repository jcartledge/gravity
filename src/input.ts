const BOMB_KEYS = ['Space', 'KeyK', 'KeyB'];
/** A bomb press stays queued this long, so a tap during the cooldown still drops. */
const BOMB_BUFFER_MS = 400;

const PREVENT = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']);

/** What the ship reads each frame: the keyboard, or the demo autopilot. */
export interface Controls {
  readonly steer: number;
  readonly climb: number;
  readonly fire: boolean;
  readonly charge: boolean;
  readonly bomb: boolean;
}

export class Input implements Controls {
  private down = new Set<string>();
  private bombAt = -Infinity;
  /** Flight-sim style: up/W dives, down/S climbs. Toggled with I, remembered across reloads. */
  invert = localStorage.getItem('gravity.invert') === '1';
  onInvert?: (inverted: boolean) => void;
  /** Every fresh key press (not auto-repeat). */
  onPress?: (code: string) => void;

  constructor() {
    addEventListener('keydown', (e) => {
      if (PREVENT.has(e.code)) e.preventDefault();
      this.down.add(e.code);
      if (!e.repeat) this.onPress?.(e.code);
      if (!e.repeat && BOMB_KEYS.includes(e.code)) this.bombAt = performance.now();
      if (e.code === 'KeyI' && !e.repeat) {
        this.invert = !this.invert;
        localStorage.setItem('gravity.invert', this.invert ? '1' : '0');
        this.onInvert?.(this.invert);
      }
    });
    addEventListener('keyup', (e) => this.down.delete(e.code));
    addEventListener('blur', () => this.down.clear());
  }

  has(...codes: string[]) {
    return codes.some((c) => this.down.has(c));
  }
  private axis(pos: string[], neg: string[]) {
    return (this.has(...pos) ? 1 : 0) - (this.has(...neg) ? 1 : 0);
  }
  get steer() { return this.axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']); }
  get climb() { return this.axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']) * (this.invert ? -1 : 1); }
  /** Auto fire: always shooting, except while holding the burn. */
  get fire() { return !this.charge; }
  get charge() { return this.has('ShiftLeft', 'ShiftRight'); }
  /** One bomb per press: true once for a recent press, then consumed. Read it only when a bomb can drop. */
  get bomb() {
    const fresh = performance.now() - this.bombAt < BOMB_BUFFER_MS;
    this.bombAt = -Infinity;
    return fresh;
  }
}
