const PREVENT = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']);

/** What the ship reads each frame: the keyboard, or the demo autopilot. */
export interface Controls {
  readonly steer: number;
  readonly climb: number;
  readonly fire: boolean;
  readonly boost: boolean;
  readonly charge: boolean;
  readonly bomb: boolean;
}

export class Input implements Controls {
  private down = new Set<string>();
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
  get fire() { return this.has('Space', 'KeyJ'); }
  get boost() { return this.has('ShiftLeft', 'ShiftRight'); }
  get charge() { return this.has('KeyE'); }
  get bomb() { return this.has('KeyK', 'KeyB'); }
}
