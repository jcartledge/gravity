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
  /** The status line: an icon sentence for the state you're in (see StatusPart). */
  status: StatusPart[];
  bombs: number;
  bombsMax: number;
  routes: { name: string; color: string; open: boolean; fresh: boolean }[];
  /** The mod stack, oldest first (the last one is lost first on a hit). */
}

/** One piece of the status line: an icon, some text, or both, in a colour. */
export interface StatusPart {
  icon?: 'gate' | 'key' | 'shield' | 'bomb';
  text?: string;
  color?: string;
}

/** Small inline icons for the status line and callouts. */
const ICON: Record<string, string> = {
  gate: '<circle r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><circle r="2" fill="currentColor"/>',
  key: '<polygon points="0,-8 6,0 0,8 -6,0" fill="currentColor" fill-opacity="0.3" stroke="currentColor" stroke-width="1.8"/><circle r="2" fill="currentColor"/>',
  shield: '<polygon points="0,-8 7,-4 7,4 0,8 -7,4 -7,-4" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  bomb: '<polygon points="0,-7 7,0 0,7 -7,0" fill="#ffe066"/>',
  hull: '<path d="M0 -8 L7 6 L0 3 L-7 6 Z" fill="currentColor" fill-opacity="0.35" stroke="currentColor" stroke-width="1.6"/>',
  hatch: '<rect x="-6" y="-6" width="12" height="12" fill="currentColor" fill-opacity="0.25" stroke="currentColor" stroke-width="1.8"/><path d="M-6 -6 L6 6 M6 -6 L-6 6" stroke="currentColor" stroke-width="1.4"/>',
  down: '<circle r="7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M0 -4 L0 3 M-3.5 0 L0 3.5 L3.5 0" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  up: '<circle r="7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M0 4 L0 -3 M-3.5 0 L0 -3.5 L3.5 0" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  depot: '<rect x="-6" y="-5" width="12" height="10" fill="none" stroke="currentColor" stroke-width="1.8"/><polygon points="0,-3 3,0 0,3 -3,0" fill="#ffe066"/>',
  target: '<circle r="6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M0 -9 L0 -4 M0 4 L0 9 M-9 0 L-4 0 M4 0 L9 0" stroke="currentColor" stroke-width="1.6"/>',
};
const icon = (k: string, extra = '') => `<svg class="ic" viewBox="-9 -9 18 18">${ICON[k] ?? extra}</svg>`;

/** A callout's options: colour, an icon before the text, or a mod's shape (by kind). */
export interface CalloutOpts {
  color?: string;
  icon?: string;
  mod?: string;
  small?: boolean;
  /** Track the point as it moves (the ship) instead of pinning where it was. */
  follow?: boolean;
}

/** A banner's options. `sub` is the small line under it: what to do next. */
export interface BannerOpts { color?: string; big?: boolean; small?: boolean; sub?: string }

/** A target marker on the horizon strip. */
export interface Marker {
  /** 0..1 across the screen. */
  x: number;
  /** Bearing in radians, 0 straight ahead. */
  rot: number;
  color: string;
  icon: string;
  label: string;
  /** 0 far .. 1 on it: how far round the distance ring is drawn. */
  near: number;
  /** Lined up on it. */
  ahead: boolean;
  /** Side targets (depots, repairs) draw small and faint. */
  minor?: boolean;
  /** The current goal: bracketed. */
  goal?: boolean;
}
const RING_C = 2 * Math.PI * 13;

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
function css(e: HTMLElement, prop: 'width' | 'opacity' | 'display' | 'background' | 'left' | 'color' | 'transform' | 'top', v: string) {
  let w = written.get(e);
  if (!w) written.set(e, (w = {}));
  if (w[prop] === v) return;
  w[prop] = v;
  e.style[prop] = v;
}

export class Hud {
  private msgTimer = 0;
  private routesKey = '';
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
    callouts: $('callouts'),
    bombs: $('bombs'),
    routes: $('routes'),
    demo: $('demo'),
    hit: $('hit'),
    pointers: $('pointers'),
    flash: $('flash'),
  };

  /** The autopilot tag: AUTO, and what it's after when that's a goal (`goal`, '' for none); null hides it. */
  autopilot(goal: string | null) {
    const e = this.els.demo;
    css(e, 'display', goal === null ? 'none' : 'block');
    text(e.lastChild as HTMLElement, goal ?? '');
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
   * Target markers along the strip a third of the way down, placed by bearing: the target's icon in
   * its colour, a ring that closes as you near it, a chevron pointing its way, and a bracket on the
   * current goal.
   */
  pointers(list: Marker[]) {
    while (this.ptrEls.length < list.length) {
      const d = document.createElement('div');
      d.className = 'ptr';
      this.els.pointers.appendChild(d);
      this.ptrEls.push(d);
    }
    // Markers that would overlap stack downward instead.
    const W = innerWidth;
    const rows: number[] = [];
    const lefts: number[] = [];
    const placed: [number, number][][] = [];
    [...list.keys()].sort((a, b) => list[a].x - list[b].x).forEach((i) => {
      const w = Math.max(40, list[i].label.length * 7) / 2 + 4;
      const x = Math.max(w, Math.min(W - w, list[i].x * W));
      let r = 0;
      while ((placed[r] ?? []).some(([px, pw]) => Math.abs(px - x) < pw + w)) r++;
      (placed[r] ??= []).push([x, w]);
      rows[i] = r;
      lefts[i] = x;
    });
    this.ptrEls.forEach((d, i) => {
      const p = list[i];
      css(d, 'display', p ? 'block' : 'none');
      if (!p) return;
      css(d, 'left', `${lefts[i].toFixed(0)}px`);
      css(d, 'top', `${rows[i] * 58}px`);
      css(d, 'color', p.color);
      const cls = `ptr${p.minor ? ' minor' : ''}${p.goal ? ' goal' : ''}${p.ahead ? ' ahead' : ''}${Math.abs(p.rot) > Math.PI / 2 ? ' behind' : ''}`;
      if (d.className !== cls) d.className = cls;
      if (d.dataset.icon !== p.icon) {
        d.dataset.icon = p.icon;
        d.innerHTML = `<svg viewBox="-20 -20 40 40">`
          + `<g class="chev"><path d="M-4 -16 L0 -20 L4 -16" fill="none" stroke="currentColor" stroke-width="2"/></g>`
          + `<circle class="track" r="13"/><circle class="ring" r="13" transform="rotate(-90)"/>`
          + `<g transform="scale(0.95)">${ICON[p.icon] ?? ''}</g>`
          + `<path class="brk" d="M-19 -12 V-19 H-12 M12 -19 H19 V-12 M19 12 V19 H12 M-12 19 H-19 V12"/></svg><div class="lbl"></div>`;
      }
      text(d.lastChild as HTMLElement, p.label);
      const svg = d.firstChild as SVGElement;
      css(svg.querySelector('.chev') as unknown as HTMLElement, 'transform', `rotate(${p.rot.toFixed(2)}rad)`);
      const n = Math.max(0.02, Math.min(1, p.near));
      (svg.querySelector('.ring') as SVGElement).setAttribute('stroke-dasharray', `${(n * RING_C).toFixed(1)} ${RING_C.toFixed(1)}`);
    });
  }

  /** The game over banner; a life lost needs nothing here (the reserve row just loses a ship). */
  ships(_alive: number, _max: number, duration: number, _lost = -1, over = false) {
    if (over) {
      this.bannerQ.length = 0;
      this.msgTimer = 0;
      this.banner('GAME OVER', duration, { big: true });
    }
  }
  private cardKey = '';
  private bombKey = '';
  private bombRing: SVGSVGElement | null = null;

  /** Lives as ship outlines, lost from the right; the ship you're flying has its hull as segments under it. */
  private renderCard(s: HudState) {
    const key = `${s.lives}`;
    if (key === this.cardKey) return;
    this.cardKey = key;
    let h = '';
    // Ships in reserve (not the one you're flying), right-aligned, taken from the left; one just goes when used.
    for (let i = 0; i < s.lives - 1; i++) h += `<svg viewBox="-12 -14 24 30"><path d="${SHIP}"/></svg>`;
    this.els.card.innerHTML = h;
  }

  /** Bombs held, as pips in threes: a ring round the bomb button on touch, a row in the ship card otherwise. */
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
        for (let i = 0; i < s.bombs; i++) {
          // Clockwise from the top, a small gap between each three.
          const a = -Math.PI / 2 + (i + Math.floor(i / 3) * 0.6) * ((Math.PI * 2) / (s.bombsMax + 1.8));
          h += `<circle cx="${(Math.cos(a) * 46).toFixed(1)}" cy="${(Math.sin(a) * 46).toFixed(1)}" r="4" class="on"/>`;
        }
        this.bombRing.innerHTML = h;
      }
      this.els.bombs.innerHTML = '';
      return;
    }
    let h = '';
    for (let i = 0; i < s.bombs; i++) h += `<i class="on${i % 3 === 2 ? ' gap' : ''}"></i>`;
    this.els.bombs.innerHTML = h;
  }

  /**
   * Banner: centre screen, for the big beats only (a world on arrival, a route opening, CORE, STAGE
   * CLEAR, GAME OVER). One at a time; the next waits its turn.
   */
  banner(text: string, duration = 1.8, opts: BannerOpts = {}) {
    if (this.msgTimer > 0 && this.bannerQ.length < 3) {
      this.bannerQ.push([text, duration, opts]);
      return;
    }
    const e = this.els.msg;
    e.textContent = text;
    if (opts.sub) {
      const d = document.createElement('div');
      d.className = 'sub';
      d.textContent = opts.sub;
      e.appendChild(d);
    }
    e.style.color = opts.color ?? '';
    e.className = opts.big ? 'big' : opts.small ? 'small' : '';
    e.style.opacity = '1';
    this.msgTimer = duration;
  }
  private bannerQ: [string, number, BannerOpts][] = [];

  /** World point → screen px (set by the game, from its camera). `on` false when behind you. */
  project: (p: { x: number; y: number; z: number }) => { x: number; y: number; on: boolean } = () => ({ x: 0, y: 0, on: false });
  private calls: { el: HTMLDivElement; p: { x: number; y: number; z: number }; age: number; life: number; row: number }[] = [];
  private callPool: HTMLDivElement[] = [];

  /** Callout: short text pinned to where something happened, drifting up as it fades (+250, SHIELD DOWN). */
  callout(text: string, at: { x: number; y: number; z: number }, opts: CalloutOpts = {}) {
    if (this.calls.length >= 24) this.retire(0);
    const el = this.callPool.pop() ?? document.createElement('div');
    el.className = `call${opts.small ? ' small' : ''}`;
    el.style.color = opts.color ?? '';
    const pre = opts.mod ? `<svg class="ic" viewBox="-10 -11 20 22"><g fill="currentColor" fill-opacity="0.35" stroke="currentColor" stroke-width="1.8">${MOD_GLYPH[opts.mod] ?? ''}</g></svg>` : opts.icon ? icon(opts.icon) : '';
    el.innerHTML = pre + (text ? `<span>${text}</span>` : '');
    el.style.opacity = '0';
    this.els.callouts.appendChild(el);
    // Callouts fired at the same spot together stack instead of overlapping.
    let row = 0;
    for (const c of this.calls) if (c.age < 0.4 && (c.p === at || (Math.abs(c.p.x - at.x) + Math.abs(c.p.y - at.y) + Math.abs(c.p.z - at.z)) < 3)) row = Math.max(row, c.row + 1);
    this.calls.push({ el, p: opts.follow ? at : { x: at.x, y: at.y, z: at.z }, age: 0, life: opts.small ? 0.8 : 1.3, row });
  }
  private retire(i: number) {
    const c = this.calls.splice(i, 1)[0];
    c.el.remove();
    this.callPool.push(c.el);
  }
  private updateCallouts(dt: number) {
    for (let i = this.calls.length - 1; i >= 0; i--) {
      const c = this.calls[i];
      c.age += dt;
      if (c.age >= c.life) { this.retire(i); continue; }
      const q = this.project(c.p);
      const k = c.age / c.life;
      css(c.el, 'opacity', q.on ? (k < 0.1 ? k / 0.1 : 1 - Math.max(0, (k - 0.6) / 0.4)).toFixed(2) : '0');
      css(c.el, 'transform', `translate(${q.x.toFixed(0)}px, ${(q.y - 18 - 22 * c.row - 46 * (1 - (1 - k) ** 2)).toFixed(0)}px) translate(-50%, -50%)`);
    }
  }

  private statusKey = '';

  update(dt: number, s: HudState) {
    const e = this.els;
    text(e.name, s.bodyName);
    text(e.info, s.bodyInfo);
    css(e.alt, 'display', s.altMax > s.altMin + 1 ? 'block' : 'none');
    const k = (s.alt - s.altMin) / Math.max(0.001, s.altMax - s.altMin);
    css(e.altBar, 'width', `${(Math.max(0, Math.min(1, k)) * 100).toFixed(1)}%`);
    text(e.score, String(s.score));
    this.struck = Math.max(0, this.struck - dt);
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
    const sk = JSON.stringify(s.status);
    if (sk !== this.statusKey) {
      this.statusKey = sk;
      e.window.innerHTML = s.status
        .map((q) => `<span style="${q.color ? `color:${q.color}` : ''}">${q.icon ? icon(q.icon) : ''}${q.text ?? ''}</span>`)
        .join('');
    }
    this.updateCallouts(s.realDt ?? dt);
    this.renderBombs(s);
    const rk = JSON.stringify(s.routes);
    if (rk !== this.routesKey) {
      this.routesKey = rk;
      e.routes.innerHTML = s.routes
        .map((r) => `<span class="${r.fresh ? 'route-new' : ''}" style="color:${r.color};opacity:${r.open ? 1 : 0.45}">${r.open ? '▶' : '▷'} ${r.name}${r.fresh ? ' ✦' : ''}</span>`)
        .join('');
    }
    css(e.charge, 'width', `${(Math.min(1, s.charge) * 100).toFixed(1)}%`);
    if (this.flashT > 0) {
      this.flashT = Math.max(0, this.flashT - (s.realDt ?? dt));
      const k = this.flashT / this.flashDur;
      e.flash.style.background = this.flashColor;
      e.flash.style.opacity = String(this.flashK * k * k);
      e.flash.style.display = this.flashT > 0 ? 'block' : 'none';
    }
    if (this.msgTimer > 0) {
      this.msgTimer -= s.realDt ?? dt;
      if (this.msgTimer <= 0) {
        e.msg.style.opacity = '0';
        const next = this.bannerQ.shift();
        if (next) this.banner(...next);
      }
    }
  }
}
