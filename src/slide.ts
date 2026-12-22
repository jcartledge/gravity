import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import { Rail, newFrame } from './rail';
import { tangentToward } from './sphere';
import { WarpTunnel } from './warptunnel';

/**
 * The slide: Crown's final gate throws you down a long, needlessly twisty chute back to Kettle (and into it),
 * swinging wide round Vane, Halo and Mire on the way. Coiling stretches corkscrew round the line; between them
 * the chute forks in two and rejoins, and the side you're strafed to as it splits is the one you take.
 * One branch of each fork is rich (powerups, rocks), the other clean (score gates).
 */

export interface Fork {
  d0: number;
  d1: number;
  /** How far each branch swings out to the side at its widest. */
  w: number;
  /** Which side (+1 right, -1 left) holds the rich branch. */
  rich: number;
  /** The branch taken: 0 until the split is committed. */
  side: number;
}

export interface Slide {
  rail: Rail;
  /** The tube's full radius (it narrows to a neck at each end: see radiusAt). */
  radius: number;
  forks: Fork[];
  tunnels: WarpTunnel[];
  /** Each fork's two branch tubes, by side (+1 right, -1 left). */
  branches: { fork: Fork; side: number; tube: WarpTunnel; k: number }[];
  /** Stretches (master distance) that coil: good for gates and rocks. */
  coils: [number, number][];
  /** Where it comes out, on the chamber wall inside Kettle. */
  arrivalU: THREE.Vector3;
}

/** 0..1..0 across a fork, smooth at both ends so the branches leave and rejoin tangentially. */
export function bump(f: Fork, d: number) {
  if (d <= f.d0 || d >= f.d1) return 0;
  const s = Math.sin(((d - f.d0) / (f.d1 - f.d0)) * Math.PI);
  return s * s;
}

/** Sideways offset of the branch taken, at distance d. */
export function laneAt(forks: Fork[], d: number) {
  for (const f of forks) if (f.side && d > f.d0 && d < f.d1) return f.side * f.w * bump(f, d);
  return 0;
}

/** The tube's radius at d: a neck at the pole and at the arrival, full width between. */
export function radiusAt(slide: Slide, d: number) {
  const ramp = CFG.transfer.rampDist, len = slide.rail.length;
  const open = Math.min(THREE.MathUtils.smoothstep(d, 0, ramp), 1 - THREE.MathUtils.smoothstep(d, len - ramp, len));
  return THREE.MathUtils.lerp(1.5, slide.radius, open);
}

/** Out from the centre line toward the wall at angle th (0 right, PI/2 the frame's up). */
export function wallDir(fr: { tan: THREE.Vector3; up: THREE.Vector3 }, th: number, out: THREE.Vector3) {
  const right = tmpR.crossVectors(fr.tan, fr.up).normalize();
  return out.copy(right).multiplyScalar(Math.cos(th)).addScaledVector(fr.up, Math.sin(th));
}
const tmpR = new THREE.Vector3();

/** A point `h` up off the wall at angle th, at master distance d, on branch `side` of a fork there. */
export function wallPoint(slide: Slide, d: number, side: number, th: number, h: number, out = new THREE.Vector3()) {
  pointOn(slide, d, side, out);
  const fr = slide.rail.frameAt(d, newFrame());
  return out.addScaledVector(wallDir(fr, th, tmpW), Math.max(0, radiusAt(slide, d) - h));
}
const tmpW = new THREE.Vector3();

/** A point at master distance d on branch `side` of whatever fork is there (0: the centre line). */
export function pointOn(slide: Slide, d: number, side: number, out = new THREE.Vector3()) {
  const fr = slide.rail.frameAt(d, newFrame());
  const right = new THREE.Vector3().crossVectors(fr.tan, fr.up).normalize();
  let off = 0;
  for (const f of slide.forks) if (d > f.d0 && d < f.d1) off = side * f.w * bump(f, d);
  return out.copy(fr.pos).addScaledVector(right, off);
}

type Section = { kind: 'calm' | 'coil' | 'fork'; to: number; amp?: number; period?: number };

const PLAN: Section[] = [
  { kind: 'calm', to: 0.07 },
  // Gentle corkscrews: the tube is wide, and tight coils make it hard to tell which way is which.
  { kind: 'coil', to: 0.21, amp: 14, period: 420 },
  { kind: 'fork', to: 0.31 },
  { kind: 'coil', to: 0.46, amp: 20, period: 380 },
  { kind: 'fork', to: 0.56 },
  { kind: 'coil', to: 0.71, amp: 12, period: 320 },
  { kind: 'fork', to: 0.81 },
  // A straight run out: the ship levels off before it comes out over Kettle.
  { kind: 'calm', to: 1 },
];

export function buildSlide(crown: Body, axis: THREE.Vector3, p0: THREE.Vector3, f0: THREE.Vector3, upStart: THREE.Vector3, kettle: Body, via: Body[], into: Body): Slide {
  // Base line: up off the pole, a swing round each world on the way, and down into Kettle.
  const pts: THREE.Vector3[] = [p0.clone(), p0.clone().addScaledVector(f0, 50).addScaledVector(axis, 20), p0.clone().addScaledVector(f0, 90).addScaledVector(axis, 140)];
  // Swing round a world at radius r, from the bearing of `prev` to the bearing of `next`.
  const around = (b: Body, prev: THREE.Vector3, next: THREE.Vector3, r: number, ks: number[], over = 0.6) => {
    const a = prev.clone().sub(b.center).normalize();
    const c = next.clone().sub(b.center).normalize();
    const n = new THREE.Vector3().crossVectors(a, c);
    if (n.lengthSq() < 1e-4) n.copy(tangentToward(a, new THREE.Vector3(0, 1, 0), new THREE.Vector3()));
    n.normalize();
    const sweep = a.angleTo(c);
    for (const k of ks) pts.push(b.center.clone().addScaledVector(a.clone().applyAxisAngle(n, sweep * k + (k - 0.5) * over), r));
  };
  // Off the pole and out round Crown (clear of its rings) to face the first world on the way.
  const outR = crown.radius * 2.15 + 60;
  pts.push(crown.center.clone().addScaledVector(axis, crown.radius + 260));
  around(crown, pts[pts.length - 1], via[0].center, outR, [0.25, 0.55, 0.85], 0);
  // Past each world on the way: an arc round its near side, between the way in and the way out, so the
  // line only ever bends one way there (swinging out past and back doubles it over into a knot).
  for (const b of via) {
    const A = pts[pts.length - 1];
    const C = via[via.indexOf(b) + 1]?.center ?? kettle.center;
    const a = A.clone().sub(b.center).normalize();
    const c = C.clone().sub(b.center).normalize();
    let n = new THREE.Vector3().crossVectors(a, c);
    if (n.lengthSq() < 1e-4) n = tangentToward(a, new THREE.Vector3(0, 1, 0), new THREE.Vector3());
    n.normalize();
    const sweep = a.angleTo(c);
    const r = b.radius + 420;
    for (const k of [0.2, 0.5, 0.8]) pts.push(b.center.clone().addScaledVector(a.clone().applyAxisAngle(n, sweep * k), r));
  }
  // Arrival: dive at Kettle's near side and punch through the shell, levelling out on the chamber wall inside.
  const near = pts[pts.length - 1].clone().sub(kettle.center).normalize();
  // Swing in along the way you're already heading, not doubling back to some fixed side.
  const travel = pts[pts.length - 1].clone().sub(pts[pts.length - 2]);
  const side = tangentToward(near, travel, new THREE.Vector3());
  const ax = new THREE.Vector3().crossVectors(near, side).normalize();
  const at = (th: number, r: number) => near.clone().applyAxisAngle(ax, th).multiplyScalar(r).add(kettle.center);
  const RK = kettle.radius;
  const rEnd = into.orbit(THREE.MathUtils.lerp(into.altMin, into.altMax, 0.4));
  const END = 0.55;
  const arrivalU = near.clone().applyAxisAngle(ax, END);
  pts.push(at(-0.75, RK + 150), at(-0.35, RK + 45), at(-0.05, RK + 4), at(0.15, into.radius - 4), at(0.35, rEnd + 1), at(END, rEnd));
  const p3 = pts[pts.length - 1].clone();
  const base = new THREE.CatmullRomCurve3(pts, false, 'centripetal');

  // Coil it: a corkscrew round the base line, its radius swelling and fading section by section.
  const Lb = base.getLength();
  const M = Math.ceil(Lb / 8);
  let spaced = base.getSpacedPoints(M);
  // Iron out kinks where the swings round each world hand over to the next: relax every point toward
  // its neighbours, many times over (about a 70-unit smoothing reach), leaving both ends exactly where
  // they are so the launch and the punch into Kettle still line up.
  const keepHead = 12, keepTail = Math.ceil(90 / (Lb / M));
  for (let pass = 0; pass < 80; pass++) {
    const prev = spaced.map((v) => v.clone());
    for (let i = keepHead; i < M - keepTail; i++) spaced[i].copy(prev[i]).multiplyScalar(0.5).addScaledVector(prev[i - 1], 0.25).addScaledVector(prev[i + 1], 0.25);
  }
  // Smoothing bunches points up on the bends; space them evenly again so the coil turns at an even rate.
  spaced = new THREE.CatmullRomCurve3(spaced, false, 'centripetal').getSpacedPoints(M);
  const mod: THREE.Vector3[] = [];
  let n1 = upStart.clone();
  let phase = 0;
  const forkFrac: [number, number][] = [];
  const coilFrac: [number, number][] = [];
  let from = 0;
  for (const s of PLAN) {
    if (s.kind === 'fork') forkFrac.push([from, s.to]);
    if (s.kind === 'coil') coilFrac.push([from, s.to]);
    from = s.to;
  }
  for (let i = 0; i <= M; i++) {
    const t = i / M;
    const tan = new THREE.Vector3().subVectors(spaced[Math.min(M, i + 1)], spaced[Math.max(0, i - 1)]).normalize();
    n1 = n1.addScaledVector(tan, -n1.dot(tan)).normalize();
    const n2 = new THREE.Vector3().crossVectors(tan, n1);
    let lo = 0;
    let amp = 0;
    let period = 200;
    for (const s of PLAN) {
      if (t <= s.to) {
        if (s.kind === 'coil') {
          const k = (t - lo) / (s.to - lo);
          amp = s.amp! * THREE.MathUtils.smoothstep(k, 0, 0.2) * (1 - THREE.MathUtils.smoothstep(k, 0.8, 1));
          period = s.period!;
        }
        break;
      }
      lo = s.to;
    }
    if (i > 0) phase += (Lb / M / period) * Math.PI * 2;
    mod.push(spaced[i].clone().addScaledVector(n1, Math.cos(phase) * amp).addScaledVector(n2, Math.sin(phase) * amp));
  }
  // The coil must start and end on the base line exactly.
  mod[0].copy(p0);
  mod[M].copy(p3);
  const rail = new Rail(new THREE.CatmullRomCurve3(mod, false, 'centripetal'), upStart, into.center, { arrivalSign: into.sign, roll: [0.95, 0.995], samples: M * 3 });

  const near2 = (frac: number) => rail.distNearest(base.getPointAt(frac));
  const T = CFG.transfer;
  const R = T.slideRadius;
  // The branches part far enough for two whole tubes side by side.
  const forks: Fork[] = forkFrac.map(([a, b]) => ({ d0: near2(a), d1: near2(b), w: R * 1.25, rich: Math.random() < 0.5 ? 1 : -1, side: 0 }));
  const coils = coilFrac.map(([a, b]) => [near2(a), near2(b)] as [number, number]);

  // Tubes: the trunk between the forks, and both branches of each.
  // Wide and dim: from inside, the wall is the floor, and it has to sit back like a planet's surface does.
  // A nearly solid dark wall, so inside reads as inside; lines fade with distance for depth.
  // Lines run right round under and behind the ship (the follow camera sits a little back), blaze
  // close by and fade into the distance.
  const tube = { radius: R, sides: 32, hoops: 3, near: [-30, -14] as [number, number], solid: true, shade: 0.985, lines: 0.32, skin: 0.035,
    far: [40, 300] as [number, number], nearBoost: [2.2, 90] as [number, number] };
  // One tube all the way: the trunk stops exactly where a fork's branches start and picks up exactly where
  // they rejoin, ring for ring (see WarpTunnel). While the two branches still lie on top of each other each
  // glows at half, so together they look like the trunk they grow out of, and each comes up to full as
  // they part. The rich branch leans to gold from the moment it starts to part (so you can tell which is
  // which before the split commits you), and back as it rejoins.
  const trunk = kettle.color.clone().lerp(new THREE.Color(0xffffff), 0.35);
  const gold = new THREE.Color(0xffc040);
  const tunnels: WarpTunnel[] = [];
  const branches: Slide['branches'] = [];
  const shape = { ...tube, neck: 1.5, ramp: T.rampDist, fade: [25, 60] as [number, number] };
  let d = 0;
  for (const f of forks) {
    tunnels.push(new WarpTunnel(rail, trunk, { ...shape, range: [d, f.d0] }));
    for (const s of [1, -1]) {
      const t = new WarpTunnel(rail, trunk, { ...shape, range: [f.d0, f.d1], offset: (x) => s * f.w * bump(f, x),
        // Apart by 2·w·bump: the branches are fully apart once that's about a tube's radius.
        gain: (x) => 0.5 + 0.5 * THREE.MathUtils.smoothstep((2 * f.w * bump(f, x)) / R, 0, 1),
        ...(s === f.rich ? { color2: gold, mix: (x: number) => THREE.MathUtils.smoothstep(bump(f, x), 0, 0.35) } : {}) });
      tunnels.push(t);
      branches.push({ fork: f, side: s, tube: t, k: 1 });
    }
    d = f.d1;
  }
  tunnels.push(new WarpTunnel(rail, trunk, { ...shape, range: [d, rail.length] }));
  return { rail, radius: R, forks, tunnels, branches, coils, arrivalU };
}
