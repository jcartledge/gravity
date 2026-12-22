import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import { Rail, newFrame } from './rail';
import { tangentToward } from './sphere';
import { WarpTunnel } from './warptunnel';

/**
 * The slide: Crown's final gate throws you down a long, needlessly twisty chute back to Kettle (and into it),
 * swinging wide round Vane, Halo and Mire on the way. One unbroken tube: after a calm start it corkscrews round
 * the line all the way, the coil's width and pace drifting smoothly, and straightens out for the run in.
 */

export interface Slide {
  rail: Rail;
  /** The tube's full radius (it narrows to a neck at each end: see radiusAt). */
  radius: number;
  tunnels: WarpTunnel[];
  /** The stretch (master distance) that coils: where the gates, rocks and hazards go. */
  coil: [number, number];
  /** Where it comes out, on the chamber wall inside Kettle. */
  arrivalU: THREE.Vector3;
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

/** A point `h` up off the wall at angle th, at master distance d. */
export function wallPoint(slide: Slide, d: number, th: number, h: number, out = new THREE.Vector3()) {
  const fr = slide.rail.frameAt(d, newFrame());
  out.copy(fr.pos);
  return out.addScaledVector(wallDir(fr, th, tmpW), Math.max(0, radiusAt(slide, d) - h));
}
const tmpW = new THREE.Vector3();

/** The centre line at master distance d. */
export function pointOn(slide: Slide, d: number, out = new THREE.Vector3()) {
  return out.copy(slide.rail.frameAt(d, newFrame()).pos);
}

// The coil: [fraction along, width, period]. A calm start, then one corkscrew the whole way, its width and
// pace drifting smoothly between these (gentle: the tube is wide, and tight coils make it hard to tell which
// way is which), easing out to a straight run in so the ship levels off before it comes out over Kettle.
const COIL: [number, number, number][] = [
  [0.07, 0, 420],
  [0.14, 14, 420],
  [0.3, 18, 400],
  [0.46, 20, 380],
  [0.62, 15, 340],
  [0.76, 12, 320],
  [0.85, 0, 320],
];
function coilAt(t: number): [number, number] {
  if (t <= COIL[0][0]) return [0, COIL[0][2]];
  for (let i = 1; i < COIL.length; i++) {
    const [t1, a1, p1] = COIL[i];
    if (t > t1) continue;
    const [t0, a0, p0] = COIL[i - 1];
    const k = THREE.MathUtils.smootherstep(t, t0, t1);
    return [THREE.MathUtils.lerp(a0, a1, k), THREE.MathUtils.lerp(p0, p1, k)];
  }
  return [0, COIL[COIL.length - 1][2]];
}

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
  for (let i = 0; i <= M; i++) {
    const t = i / M;
    const tan = new THREE.Vector3().subVectors(spaced[Math.min(M, i + 1)], spaced[Math.max(0, i - 1)]).normalize();
    n1 = n1.addScaledVector(tan, -n1.dot(tan)).normalize();
    const n2 = new THREE.Vector3().crossVectors(tan, n1);
    const [amp, period] = coilAt(t);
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
  const coil: [number, number] = [near2(COIL[0][0]), near2(COIL[COIL.length - 1][0])];

  // Wide and dim: from inside, the wall is the floor, and it has to sit back like a planet's surface does.
  // A nearly solid dark wall, so inside reads as inside; lines fade with distance for depth.
  // Lines run right round under and behind the ship (the follow camera sits a little back), blaze
  // close by and fade into the distance.
  const tube = { radius: R, sides: 32, hoops: 3, near: [-30, -14] as [number, number], solid: true, shade: 0.9, lines: 0.32, skin: 0.02,
    // The floor (about 140° round under the ship) stays whole; overhead, the wall opens to a dimmed window out.
    window: [1.2, 0.6, 0.45] as [number, number, number],
    far: [40, 300] as [number, number], nearBoost: [2.2, 90] as [number, number] };
  const trunk = kettle.color.clone().lerp(new THREE.Color(0xffffff), 0.35);
  const tunnels = [new WarpTunnel(rail, trunk, { ...tube, neck: 1.5, ramp: T.rampDist })];
  return { rail, radius: R, tunnels, coil, arrivalU };
}
