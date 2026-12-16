import { glyphPath, MODS } from './powerups';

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
  bombs: number;
  bombsMax: number;
  routes: { name: string; color: string; open: boolean; fresh: boolean }[];
  /** A row per world: has it been visited, are you there, its keys (destination colour, open), and Crown's master key. */
  progress: ProgressRow[];
  /** The mod stack, oldest first (the last one is lost first on a hit). */
}

export interface ProgressRow {
  color: string;
  visited: boolean;
  here: boolean;
  keys: { color: string; open: boolean }[];
  master?: 'sealed' | 'armed' | 'down';
}

const MASTER_COLOR = '#ffe9b0';
function progWorld(r: ProgressRow) {
  const c = r.color;
  return `<svg width="16" height="16" viewBox="-8 -8 16 16">${r.here ? '<circle r="7.5" fill="none" stroke="#fff" stroke-width="1" opacity="0.9"/>' : ''}`
    + `<circle r="5" fill="${c}" fill-opacity="${r.visited ? 0.18 : 0}" stroke="${c}" stroke-width="1.5" opacity="${r.visited ? 1 : 0.28}"${r.here ? ` style="filter:drop-shadow(0 0 4px ${c})"` : ''}/></svg>`;
}
function progKey(c: string, open: boolean) {
  return `<svg width="10" height="14" viewBox="-5 -7 10 14"><polygon points="0,-6 4.5,0 0,6 -4.5,0" fill="${c}" fill-opacity="${open ? 0.35 : 0}" stroke="${c}" stroke-width="1.3" opacity="${open ? 1 : 0.3}"${open ? ` style="filter:drop-shadow(0 0 3px ${c})"` : ''}/>${open ? `<circle r="1.4" fill="${c}"/>` : ''}</svg>`;
}
function progMaster(state: 'sealed' | 'armed' | 'down') {
  const c = MASTER_COLOR, o = state === 'sealed' ? 0.3 : 1;
  return `<svg width="16" height="16" viewBox="-8 -8 16 16" style="margin-left:5px">${state === 'armed' ? `<circle r="7.5" fill="none" stroke="${c}" stroke-width="1" stroke-dasharray="2 2"/>` : ''}`
    + `<polygon points="0,-6.5 5.5,0 0,6.5 -5.5,0" fill="${c}" fill-opacity="${state === 'down' ? 0.8 : state === 'armed' ? 0.25 : 0}" stroke="${c}" stroke-width="1.4" opacity="${o}"${state !== 'sealed' ? ` style="filter:drop-shadow(0 0 4px ${c})"` : ''}/>`
    + `<line x1="-5.5" y1="0" x2="5.5" y2="0" stroke="${c}" stroke-width="1" opacity="${o * 0.8}"/></svg>`;
}

/** Small inline icons for callouts. */
const ICON: Record<string, string> = {
  gate: '<circle r="6.5" fill="none" stroke="currentColor" stroke-width="2"/><circle r="2" fill="currentColor"/>',
  key: '<polygon points="0,-8 6,0 0,8 -6,0" fill="currentColor" fill-opacity="0.3" stroke="currentColor" stroke-width="1.8"/><circle r="2" fill="currentColor"/>',
  shield: '<polygon points="0,-8 7,-4 7,4 0,8 -7,4 -7,-4" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  bomb: '<polygon points="0,-7 7,0 0,7 -7,0" fill="#ffe066"/>',
  hull: '<path d="M0 -8 L7 6 L0 3 L-7 6 Z" fill="currentColor" fill-opacity="0.35" stroke="currentColor" stroke-width="1.6"/>',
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
  label: string;
  /** Lined up on it. */
  ahead: boolean;
  /** Side targets (depots, repairs) draw small and faint. */
  minor?: boolean;
}

const SVG = 'http://www.w3.org/2000/svg';
/** The ship's outline: lives, everywhere they're shown. */
const SHIP = 'M0 -12 L10 9 L0 4 L-10 9 Z';
/** Each mod drawn as its pickup's glyph (see powerups.ts). */
const MOD_GLYPH: Record<string, string> = Object.fromEntries(MODS.map((m) => [m, glyphPath(m, 9)]));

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
    msg: $('msg'),
    callouts: $('callouts'),
    bombs: $('bombs'),
    routes: $('routes'),
    prog: $('prog'),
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
   * Target pointers along the strip a third of the way down, placed by bearing: an arrow in the
   * target's colour turned its way, with a label. `ahead` blinks it when you're lined up.
   */
  pointers(list: Marker[]) {
    while (this.ptrEls.length < list.length) {
      const d = document.createElement('div');
      d.className = 'ptr';
      this.els.pointers.appendChild(d);
      this.ptrEls.push(d);
    }
    // Markers that would overlap stack downward instead. They keep clear of the world card (top left)
    // where it reaches down to their strip.
    const W = innerWidth;
    const minX = this.cardClear();
    const rows: number[] = [];
    const lefts: number[] = [];
    const placed: [number, number][][] = [];
    [...list.keys()].sort((a, b) => list[a].x - list[b].x).forEach((i) => {
      const w = Math.max(24, list[i].label.length * 8) / 2 + 6;
      const x = Math.max(w + minX, Math.min(W - w, list[i].x * W));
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
      css(d, 'top', `${rows[i] * 40}px`);
      css(d, 'color', p.color);
      const cls = `ptr${p.minor ? ' minor' : ''}${p.ahead ? ' ahead' : ''}`;
      if (d.className !== cls) d.className = cls;
      if (!d.firstChild) d.innerHTML = '<span class="arrow">▲</span><div class="lbl"></div>';
      css(d.firstChild as HTMLElement, 'transform', `rotate(${p.rot.toFixed(2)}rad)`);
      text(d.lastChild as HTMLElement, p.label);
    });
  }

  /** How far right of the left edge pointers must stay to miss the world card (0 if it ends above them). */
  private clearX = -1;
  private clearFor = '';
  private cardClear() {
    const size = `${innerWidth}x${innerHeight}`;
    if (this.clearX < 0 || size !== this.clearFor) {
      this.clearFor = size;
      const card = document.getElementById('tl')!.getBoundingClientRect();
      const strip = this.els.pointers.getBoundingClientRect().top;
      this.clearX = card.bottom > strip - 30 ? card.right : 0;
    }
    return this.clearX;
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
  private calls: { el: HTMLDivElement; p: { x: number; y: number; z: number }; age: number; life: number; row: number; w: number }[] = [];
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
    this.calls.push({ el, p: opts.follow ? at : { x: at.x, y: at.y, z: at.z }, age: 0, life: opts.small ? 0.8 : 1.3, row, w: el.offsetWidth / 2 + 6 });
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
      css(c.el, 'transform', `translate(${Math.max(c.w, Math.min(innerWidth - c.w, q.x)).toFixed(0)}px, ${(q.y - 18 - 22 * c.row - 46 * (1 - (1 - k) ** 2)).toFixed(0)}px) translate(-50%, -50%)`);
    }
  }

  private progKey = '';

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
    const pk = JSON.stringify(s.progress);
    if (pk !== this.progKey) {
      this.progKey = pk;
      this.clearX = -1;
      e.prog.innerHTML = s.progress
        .map((r) => `<div class="row">${progWorld(r)}${r.keys.map((k) => progKey(k.color, k.open)).join('')}${r.master ? progMaster(r.master) : ''}</div>`)
        .join('');
    }
    this.updateCallouts(s.realDt ?? dt);
    this.renderBombs(s);
    const rk = JSON.stringify(s.routes);
    if (rk !== this.routesKey) {
      this.routesKey = rk;
      this.clearX = -1;
      e.routes.innerHTML = s.routes
        .map((r) => `<span class="${r.fresh ? 'route-new' : ''}" style="color:${r.color};opacity:${r.open ? 1 : 0.45}">${r.open ? '▶' : '▷'} ${r.name}${r.fresh ? ' ✦' : ''}</span>`)
        .join('');
    }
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
