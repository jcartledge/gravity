const PREVENT = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']);

export class Input {
  private down = new Set<string>();

  constructor() {
    addEventListener('keydown', (e) => {
      if (PREVENT.has(e.code)) e.preventDefault();
      this.down.add(e.code);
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
  get climb() { return this.axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']); }
  get fire() { return this.has('Space', 'KeyJ'); }
  get boost() { return this.has('ShiftLeft', 'ShiftRight'); }
  get charge() { return this.has('KeyE'); }
}
