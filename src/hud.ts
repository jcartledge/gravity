const $ = (id: string) => document.getElementById(id) as HTMLElement;

export interface HudState {
  bodyName: string;
  bodyInfo: string;
  alt: number;
  altMin: number;
  altMax: number;
  score: number;
  hull: number;
  hullMax: number;
  charge: number;
  windowText: string;
}

export class Hud {
  private msgTimer = 0;
  private els = {
    name: $('body-name'),
    info: $('body-info'),
    altVal: $('alt-val'),
    altBar: $('alt-bar'),
    score: $('score'),
    hull: $('hull'),
    window: $('window'),
    charge: $('charge-bar'),
    msg: $('msg'),
  };

  message(text: string, duration = 1.6) {
    this.els.msg.textContent = text;
    this.els.msg.style.opacity = '1';
    this.msgTimer = duration;
  }

  update(dt: number, s: HudState) {
    const e = this.els;
    e.name.textContent = s.bodyName;
    e.info.textContent = s.bodyInfo;
    e.altVal.textContent = s.altMax > s.altMin + 1 ? s.alt.toFixed(1) : '—';
    const k = (s.alt - s.altMin) / Math.max(0.001, s.altMax - s.altMin);
    e.altBar.style.width = `${Math.max(0, Math.min(1, k)) * 100}%`;
    e.score.textContent = String(s.score);
    e.hull.textContent = '■'.repeat(Math.max(0, s.hull)) + '□'.repeat(Math.max(0, s.hullMax - s.hull));
    e.window.textContent = s.windowText;
    e.charge.style.width = `${Math.min(1, s.charge) * 100}%`;
    if (this.msgTimer > 0) {
      this.msgTimer -= dt;
      if (this.msgTimer <= 0) e.msg.style.opacity = '0';
    }
  }
}
