const $ = (id: string) => document.getElementById(id) as HTMLElement;

export interface HudState {
  /** Unscaled frame time; screen flashes fade on this so slow motion doesn't hold them. */
  realDt?: number;
  bodyName: string;
  bodyInfo: string;
  alt: number;
  altMin: number;
  altMax: number;
  score: number;
  hull: number;
  hullMax: number;
  lives: number;
  livesMax: number;
  charge: number;
  windowText: string;
  bombs: number;
  bombsMax: number;
  routes: { name: string; color: string; open: boolean; fresh: boolean }[];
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
  private ptrEls: HTMLDivElement[] = [];
  private els = {
    name: $('body-name'),
    info: $('body-info'),
    altVal: $('alt-val'),
    altBar: $('alt-bar'),
    score: $('score'),
    hull: $('hull'),
    lives: $('lives'),
    window: $('window'),
    charge: $('charge-bar'),
    msg: $('msg'),
    bombs: $('bombs'),
    routes: $('routes'),
    mods: $('mods'),
    demo: $('demo'),
    hit: $('hit'),
    pointers: $('pointers'),
    flash: $('flash'),
    ships: $('ships'),
    objective: $('objective'),
    mission: $('mission'),
  };
  private objKey = '';
  private missionTimer = 0;
  private missionQueue: { title: string; text: string }[] = [];

  /** Standing objective under the routes: the goal, and the next step. Blinks when the step changes. */
  objective(goal: string, step: string) {
    const k = goal + '|' + step;
    if (k === this.objKey) return;
    const stepChanged = !this.objKey.endsWith('|' + step);
    this.objKey = k;
    const e = this.els.objective;
    (e.firstElementChild as HTMLElement).textContent = goal;
    (e.lastElementChild as HTMLElement).textContent = step;
    if (stepChanged) {
      e.classList.remove('fresh');
      void e.offsetWidth; // restart the blink
      e.classList.add('fresh');
    }
  }

  /** Mission banner near the top: held a few seconds, longer for longer text. Queued if one is up. */
  mission(title: string, text: string) {
    if (this.missionTimer > 0) { this.missionQueue.push({ title, text }); return; }
    const e = this.els.mission;
    (e.firstElementChild as HTMLElement).textContent = title;
    (e.lastElementChild as HTMLElement).textContent = text;
    e.classList.add('on');
    this.missionTimer = 2.5 + text.length * 0.035;
  }

  clearMission() {
    this.missionQueue = [];
    this.missionTimer = 0;
    this.els.mission.classList.remove('on');
  }
  private shipsTimer = 0;

  /** null hides the autopilot banner; otherwise shows it with what the autopilot is up to. */
  autopilot(intent: string | null) {
    const e = this.els.demo;
    e.style.display = intent === null ? 'none' : 'block';
    if (intent === null) return;
    // "autopilot" stays centred; the action hangs off its right edge so changing it never shifts the text.
    if (!e.firstChild) e.innerHTML = `<span class="ap">autopilot<span class="intent"></span></span><div class="sub">take control</div>`;
    const it = e.querySelector<HTMLSpanElement>('.intent')!;
    if (it.textContent !== intent) it.textContent = intent;
  }

  /** Screen-edge flash. `hull` also makes the hull readout flare. */
  /** Whole-screen flash that fades out over `duration` seconds (ease-out). */
  flash(color: string, strength: number, duration: number) {
    this.flashColor = color;
    this.flashK = strength;
    this.flashT = this.flashDur = duration;
  }
  private flashColor = '#ff1030';
  private flashK = 0;
  private flashT = 0;
  private flashDur = 1;

  hit(color: string, strength: number, hull = false) {
    this.hitColor = color;
    this.hitK = Math.max(this.hitK, strength);
    if (hull) this.struck = 0.6;
  }

  /**
   * Target pointers along the top third. `x` is 0..1 across the screen, `rot` the arrow's
   * rotation in radians (0 = straight ahead), `ahead` blinks it when you're lined up.
   */
  pointers(list: { x: number; rot: number; color: string; label: string; ahead: boolean }[]) {
    while (this.ptrEls.length < list.length) {
      const d = document.createElement('div');
      d.className = 'ptr';
      d.innerHTML = '<span class="arrow">▲</span><div class="lbl"></div>';
      this.els.pointers.appendChild(d);
      this.ptrEls.push(d);
    }
    this.ptrEls.forEach((d, i) => {
      const p = list[i];
      d.style.display = p ? 'block' : 'none';
      if (!p) return;
      d.style.left = `${(p.x * 100).toFixed(2)}%`;
      d.style.color = p.color;
      d.classList.toggle('ahead', p.ahead);
      (d.firstChild as HTMLElement).style.transform = `rotate(${p.rot.toFixed(3)}rad)`;
      (d.lastChild as HTMLElement).textContent = p.label;
    });
  }

  /**
   * Centre-screen lives display: one ship per life, dead ones greyed. `lost` marks the
   * ship that has just gone (it flashes before greying); `over` adds GAME OVER.
   */
  ships(alive: number, max: number, duration: number, lost = -1, over = false) {
    const row = this.els.ships.firstElementChild as HTMLElement;
    row.innerHTML = '';
    for (let i = 0; i < max; i++) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '-12 -14 24 26');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M0 -12 L10 9 L0 4 L-10 9 Z');
      svg.appendChild(path);
      const dead = max - alive; // grey out from the left
      if (i < dead) svg.classList.add('dead');
      if (lost >= 0 && i === dead - 1) svg.classList.add('dying');
      row.appendChild(svg);
    }
    if (lost >= 0) { this.els.msg.style.opacity = '0'; this.msgTimer = 0; } // icons replace any text
    this.els.ships.classList.toggle('gameover', over);
    this.els.ships.classList.add('on');
    this.shipsTimer = duration;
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
    e.lives.textContent = '▲'.repeat(Math.max(0, s.lives)) + '△'.repeat(Math.max(0, s.livesMax - s.lives));
    e.hull.classList.toggle('struck', this.struck > 0);
    e.hull.classList.toggle('low', this.struck <= 0 && s.hull === 1);

    // Edge vignette: hit flashes decay; on the last hull point a faint pulse lingers.
    this.hitK *= Math.exp(-3.5 * dt);
    const pulse = s.hull === 1 ? 0.12 + 0.08 * Math.sin(performance.now() * 0.008) : 0;
    const hk = Math.max(this.hitK, pulse);
    const col = this.hitK > pulse ? this.hitColor : '#ff2040';
    e.hit.style.opacity = hk.toFixed(3);
    // Hidden outright when idle: Safari tints its tab bar from full-screen fixed layers even at opacity 0.
    e.hit.style.display = hk > 0.002 ? 'block' : 'none';
    e.hit.style.background = `radial-gradient(ellipse at center, transparent 35%, ${col} 140%)`;
    e.window.textContent = s.windowText;
    e.bombs.textContent = '◆'.repeat(s.bombs) + '◇'.repeat(Math.max(0, s.bombsMax - s.bombs));
    const rk = JSON.stringify(s.routes);
    if (rk !== this.routesKey) {
      this.routesKey = rk;
      e.routes.innerHTML = s.routes
        .map((r) => `<span class="${r.fresh ? 'route-new' : ''}" style="color:${r.color};opacity:${r.open ? 1 : 0.45}">${r.open ? '▶' : '▷'} ${r.name}${r.fresh ? ' ✦' : ''}</span>`)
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
    if (this.flashT > 0) {
      this.flashT = Math.max(0, this.flashT - (s.realDt ?? dt));
      const k = this.flashT / this.flashDur;
      e.flash.style.background = this.flashColor;
      e.flash.style.opacity = String(this.flashK * k * k);
      e.flash.style.display = this.flashT > 0 ? 'block' : 'none';
    }
    if (this.shipsTimer > 0) {
      this.shipsTimer -= s.realDt ?? dt;
      if (this.shipsTimer <= 0) this.els.ships.classList.remove('on');
    }
    if (this.missionTimer > 0) {
      this.missionTimer -= s.realDt ?? dt;
      if (this.missionTimer <= 0) {
        this.els.mission.classList.remove('on');
        const next = this.missionQueue.shift();
        // A beat between banners so the fade reads.
        if (next) setTimeout(() => this.mission(next.title, next.text), 600);
      }
    }
    if (this.msgTimer > 0) {
      this.msgTimer -= dt;
      if (this.msgTimer <= 0) e.msg.style.opacity = '0';
    }
  }
}
