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
  bombs: number;
  bombsMax: number;
  routes: { name: string; color: string; open: boolean }[];
  mods: { letter: string; color: string }[];
  modsMax: number;
}

export class Hud {
  private msgTimer = 0;
  private routesKey = '';
  private modsKey = '';
  private hitK = 0;
  private hitColor = '#ff2040';
  private struck = 0;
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
    bombs: $('bombs'),
    routes: $('routes'),
    mods: $('mods'),
    demo: $('demo'),
    hit: $('hit'),
  };

  /** null hides the demo banner; otherwise shows it with what the autopilot is up to. */
  demo(intent: string | null) {
    const e = this.els.demo;
    e.style.display = intent === null ? 'none' : 'block';
    if (intent !== null) e.innerHTML = `demo <span class="intent">${intent}</span><div class="sub">press any key to play &middot; M toggles demo</div>`;
  }

  /** Screen-edge flash. `hull` also makes the hull readout flare. */
  hit(color: string, strength: number, hull = false) {
    this.hitColor = color;
    this.hitK = Math.max(this.hitK, strength);
    if (hull) this.struck = 0.6;
  }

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
    this.struck = Math.max(0, this.struck - dt);
    e.hull.classList.toggle('struck', this.struck > 0);
    e.hull.classList.toggle('low', this.struck <= 0 && s.hull === 1);

    // Edge vignette: hit flashes decay; on the last hull point a faint pulse lingers.
    this.hitK *= Math.exp(-3.5 * dt);
    const pulse = s.hull === 1 ? 0.12 + 0.08 * Math.sin(performance.now() * 0.008) : 0;
    const hk = Math.max(this.hitK, pulse);
    const col = this.hitK > pulse ? this.hitColor : '#ff2040';
    e.hit.style.opacity = hk.toFixed(3);
    e.hit.style.background = `radial-gradient(ellipse at center, transparent 35%, ${col} 140%)`;
    e.window.textContent = s.windowText;
    e.bombs.textContent = '◆'.repeat(s.bombs) + '◇'.repeat(Math.max(0, s.bombsMax - s.bombs));
    const rk = JSON.stringify(s.routes);
    if (rk !== this.routesKey) {
      this.routesKey = rk;
      e.routes.innerHTML = s.routes
        .map((r) => `<span style="color:${r.color};opacity:${r.open ? 1 : 0.45}">${r.open ? '▶' : '▷'} ${r.name}</span>`)
        .join('');
    }
    const mk = JSON.stringify(s.mods);
    if (mk !== this.modsKey) {
      this.modsKey = mk;
      // Most recent level (lost first on a hit) is underlined.
      e.mods.innerHTML = s.mods
        .map((m, i) => `<span style="color:${m.color}${i === s.mods.length - 1 ? ';text-decoration:underline' : ''}">${m.letter}</span>`)
        .join('') + '<span style="opacity:0.3">' + '·'.repeat(Math.max(0, s.modsMax - s.mods.length)) + '</span>';
    }
    e.charge.style.width = `${Math.min(1, s.charge) * 100}%`;
    if (this.msgTimer > 0) {
      this.msgTimer -= dt;
      if (this.msgTimer <= 0) e.msg.style.opacity = '0';
    }
  }
}
