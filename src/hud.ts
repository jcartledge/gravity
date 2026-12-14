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
  /** The mod stack, oldest first (the last one is lost first on a hit). */
  mods: { kind: string; color: string }[];
  modsMax: number;
}

const SVG = 'http://www.w3.org/2000/svg';
/** The ship's outline: lives, everywhere they're shown. */
const SHIP = 'M0 -12 L10 9 L0 4 L-10 9 Z';
/** Each mod drawn as its pickup's shape (see powerups.ts): spread tetra, seek octa, blast ico, pierce spike. */
const MOD_GLYPH: Record<string, string> = {
  spread: '<polygon points="0,-8 7.5,6 -7.5,6"/>',
  seek: '<polygon points="0,-9 7,0 0,9 -7,0"/>',
  blast: '<polygon points="0,-8 7,-4 7,4 0,8 -7,4 -7,-4"/>',
  pierce: '<polygon points="0,-10 4,8 -4,8"/>',
};

/** DOM writes only when the value changes: an unchanged write still costs a style/layout pass. */
function text(e: HTMLElement, v: string) {
  if (e.textContent !== v) e.textContent = v;
}
// Last value written per element and property (read-back style values come normalised, so can't be compared).
const written = new WeakMap<HTMLElement, Record<string, string>>();
function css(e: HTMLElement, prop: 'width' | 'opacity' | 'display' | 'background' | 'left' | 'color' | 'transform', v: string) {
  let w = written.get(e);
  if (!w) written.set(e, (w = {}));
  if (w[prop] === v) return;
  w[prop] = v;
  e.style[prop] = v;
}

export class Hud {
  private msgTimer = 0;
  private routesKey = '';
  private modsKey = '';
  private hitK = 0;
  private hitColor = '#ff2040';
  private struck = 0;
  private hitCol = '';
  private ptrEls: HTMLDivElement[] = [];
  private els = {
    name: $('body-name'),
    info: $('body-info'),
    alt: $('alt'),
    altBar: $('alt-bar'),
    score: $('score'),
    card: $('card'),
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
  };
  private shipsTimer = 0;

  /** null hides the autopilot tag. (What it's doing will show as a bracket on its goal, not a sentence.) */
  autopilot(intent: string | null) {
    const e = this.els.demo;
    css(e, 'display', intent === null ? 'none' : 'block');
    text(e, 'auto');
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
      css(d, 'display', p ? 'block' : 'none');
      if (!p) return;
      css(d, 'left', `${(p.x * 100).toFixed(1)}%`);
      css(d, 'color', p.color);
      if (d.classList.contains('ahead') !== p.ahead) d.classList.toggle('ahead', p.ahead);
      css(d.firstChild as HTMLElement, 'transform', `rotate(${p.rot.toFixed(2)}rad)`);
      text(d.lastChild as HTMLElement, p.label);
    });
  }

  /**
   * A life lost (`lost` >= 0: that ship breaks in the corner card) or the game over. Arrival and respawn
   * need nothing: the card is always there.
   */
  ships(_alive: number, _max: number, duration: number, lost = -1, over = false) {
    if (lost >= 0) this.dying = 1.1;
    if (over) {
      this.els.ships.classList.add('gameover', 'on');
      this.shipsTimer = duration;
    }
  }
  private dying = 0;
  private cardKey = '';
  private bombKey = '';
  private bombRing: SVGSVGElement | null = null;

  /** Lives as ship outlines, lost from the right; the ship you're flying has its hull as segments under it. */
  private renderCard(s: HudState) {
    const dying = this.dying > 0;
    const key = `${s.lives}/${s.livesMax}/${s.hull}/${s.hullMax}/${dying}`;
    if (key === this.cardKey) return;
    this.cardKey = key;
    let h = '';
    for (let i = 0; i < s.livesMax; i++) {
      const alive = i < s.lives;
      const cls = alive ? (i === s.lives - 1 ? 'cur' : 'alive') : dying && i === s.lives ? 'dying' : 'dead';
      let segs = '';
      if (i === s.lives - 1) {
        for (let k = 0; k < s.hullMax; k++) {
          const w = 20 / s.hullMax;
          segs += `<rect x="${(-10 + k * w + 0.8).toFixed(1)}" y="13" width="${(w - 1.6).toFixed(1)}" height="5" class="${k < s.hull ? 'on' : ''}"/>`;
        }
      }
      h += `<svg viewBox="-12 -14 24 32" class="${cls}${s.hull === 1 && cls === 'cur' ? ' low' : ''}"><path d="${SHIP}"/>${segs}</svg>`;
    }
    this.els.card.innerHTML = h;
  }

  /** Bombs as pips in threes: a ring round the bomb button on touch, a row in the ship card otherwise. */
  private renderBombs(s: HudState) {
    const touch = document.body.classList.contains('touch');
    const key = `${s.bombs}/${s.bombsMax}/${touch}`;
    if (key === this.bombKey) return;
    this.bombKey = key;
    if (touch) {
      const btn = document.querySelector('#touch .bomb');
      if (btn && !this.bombRing) {
        this.bombRing = document.createElementNS(SVG, 'svg');
        this.bombRing.setAttribute('viewBox', '-50 -50 100 100');
        this.bombRing.classList.add('ring');
        btn.appendChild(this.bombRing);
      }
      if (this.bombRing) {
        let h = '';
        for (let i = 0; i < s.bombsMax; i++) {
          // Clockwise from the top, a small gap between each three.
          const a = -Math.PI / 2 + (i + Math.floor(i / 3) * 0.6) * ((Math.PI * 2) / (s.bombsMax + 1.8));
          h += `<circle cx="${(Math.cos(a) * 46).toFixed(1)}" cy="${(Math.sin(a) * 46).toFixed(1)}" r="4" class="${i < s.bombs ? 'on' : ''}"/>`;
        }
        this.bombRing.innerHTML = h;
      }
      this.els.bombs.innerHTML = '';
      return;
    }
    let h = '';
    for (let i = 0; i < s.bombsMax; i++) h += `<i class="${i < s.bombs ? 'on' : ''}${i % 3 === 2 ? ' gap' : ''}"></i>`;
    this.els.bombs.innerHTML = h;
  }

  /** Mods as their pickup shapes with a level; the one lost next is outlined. */
  private renderMods(s: HudState) {
    const order: string[] = [];
    const n: Record<string, number> = {};
    const col: Record<string, string> = {};
    for (const m of s.mods) {
      if (!(m.kind in n)) { order.push(m.kind); n[m.kind] = 0; col[m.kind] = m.color; }
      n[m.kind]++;
    }
    const next = s.mods[s.mods.length - 1]?.kind;
    this.els.mods.innerHTML = order
      .map((k) => `<span class="mod${k === next ? ' next' : ''}" style="color:${col[k]}"><svg viewBox="-10 -11 20 22">${MOD_GLYPH[k] ?? ''}</svg>${n[k] > 1 ? n[k] : ''}</span>`)
      .join('');
  }

  message(text: string, duration = 1.6) {
    this.els.msg.textContent = text;
    this.els.msg.style.opacity = '1';
    this.msgTimer = duration;
  }

  update(dt: number, s: HudState) {
    const e = this.els;
    text(e.name, s.bodyName);
    text(e.info, s.bodyInfo);
    css(e.alt, 'display', s.altMax > s.altMin + 1 ? 'block' : 'none');
    const k = (s.alt - s.altMin) / Math.max(0.001, s.altMax - s.altMin);
    css(e.altBar, 'width', `${(Math.max(0, Math.min(1, k)) * 100).toFixed(1)}%`);
    text(e.score, String(s.score));
    this.struck = Math.max(0, this.struck - dt);
    this.dying = Math.max(0, this.dying - (s.realDt ?? dt));
    this.renderCard(s);
    e.card.classList.toggle('struck', this.struck > 0);

    // Edge vignette: hit flashes decay; on the last hull point a faint pulse lingers.
    this.hitK *= Math.exp(-3.5 * dt);
    const pulse = s.hull === 1 ? 0.12 + 0.08 * Math.sin(performance.now() * 0.008) : 0;
    const hk = Math.max(this.hitK, pulse);
    const col = this.hitK > pulse ? this.hitColor : '#ff2040';
    // Hidden outright when idle: Safari tints its tab bar from full-screen fixed layers even at opacity 0.
    css(e.hit, 'display', hk > 0.002 ? 'block' : 'none');
    if (hk > 0.002) {
      css(e.hit, 'opacity', hk.toFixed(2));
      if (this.hitCol !== col) {
        this.hitCol = col;
        e.hit.style.background = `radial-gradient(ellipse at center, transparent 35%, ${col} 140%)`;
      }
    }
    text(e.window, s.windowText);
    this.renderBombs(s);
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
      this.renderMods(s);
    }
    css(e.charge, 'width', `${(Math.min(1, s.charge) * 100).toFixed(1)}%`);
    if (this.flashT > 0) {
      this.flashT = Math.max(0, this.flashT - (s.realDt ?? dt));
      const k = this.flashT / this.flashDur;
      e.flash.style.background = this.flashColor;
      e.flash.style.opacity = String(this.flashK * k * k);
      e.flash.style.display = this.flashT > 0 ? 'block' : 'none';
    }
    if (this.shipsTimer > 0) {
      this.shipsTimer -= s.realDt ?? dt;
      if (this.shipsTimer <= 0) this.els.ships.classList.remove('on', 'gameover');
    }
    if (this.msgTimer > 0) {
      this.msgTimer -= dt;
      if (this.msgTimer <= 0) e.msg.style.opacity = '0';
    }
  }
}
