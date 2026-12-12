import * as THREE from 'three';

export interface RailFrame {
  pos: THREE.Vector3;
  tan: THREE.Vector3;
  up: THREE.Vector3;
}

export interface RailOpts {
  /** -1 when arriving inside a hollow, where up points at the centre. */
  arrivalSign?: number;
  /** Stretch of the rail (0..1 of the curve) over which up rolls round to the arrival's. */
  roll?: [number, number];
  /** Extra whole turns of barrel roll thrown in over that stretch, radians (a multiple of 2π). */
  extraRoll?: number;
  /** Samples along the curve (default 400); long, twisty rails want more. */
  samples?: number;
}

/**
 * A rail along any curve, with arc-length lookup and a smooth "up" frame: parallel-transported
 * from the launch normal, and rolled round to the arrival body's radial up over `roll`, so the
 * handoff to surface flight is seamless.
 */
export class Rail {
  readonly length: number;
  private pos: THREE.Vector3[] = [];
  private tan: THREE.Vector3[] = [];
  private up: THREE.Vector3[] = [];
  private cum: number[] = [];
  private n: number;

  static bezier(p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3, upStart: THREE.Vector3, arrivalCenter: THREE.Vector3, opts: RailOpts = {}) {
    return new Rail(new THREE.CubicBezierCurve3(p0.clone(), p1.clone(), p2.clone(), p3.clone()), upStart, arrivalCenter, opts);
  }

  constructor(curve: THREE.Curve<THREE.Vector3>, upStart: THREE.Vector3, arrivalCenter: THREE.Vector3, opts: RailOpts = {}) {
    const sign = opts.arrivalSign ?? 1;
    const [r0, r1] = opts.roll ?? [0.1, 0.97];
    const extra = opts.extraRoll ?? 0;
    const SAMPLES = (this.n = opts.samples ?? 400);
    let total = 0;
    let prevUp = upStart.clone();
    let prevAngle = 0;
    const radial = new THREE.Vector3();
    const cross = new THREE.Vector3();
    for (let i = 0; i <= SAMPLES; i++) {
      const t = i / SAMPLES;
      const p = curve.getPoint(t);
      const tg = curve.getTangent(t).normalize();
      // parallel transport (projection approximation — fine at this sample density)
      const up = prevUp.clone().addScaledVector(tg, -prevUp.dot(tg)).normalize();
      prevUp = up.clone();
      // Roll (about the tangent) toward the arrival body's radial up. Rotating rather than lerping
      // avoids flips when the two ups are nearly opposite; the angle is unwrapped so a half turn
      // never jumps between +π and -π partway through.
      radial.copy(p).sub(arrivalCenter).multiplyScalar(sign);
      radial.addScaledVector(tg, -radial.dot(tg)).normalize();
      let angle = Math.atan2(cross.crossVectors(up, radial).dot(tg), up.dot(radial));
      if (i > 0) angle += Math.round((prevAngle - angle) / (Math.PI * 2)) * Math.PI * 2;
      prevAngle = angle;
      const w = THREE.MathUtils.smoothstep(t, r0, r1);
      const blended = up.clone().applyAxisAngle(tg, (angle + extra) * w);
      if (i > 0) total += p.distanceTo(this.pos[i - 1]);
      this.pos.push(p);
      this.tan.push(tg);
      this.up.push(blended);
      this.cum.push(total);
    }
    this.length = total;
  }

  /** Distance along the rail of the sample nearest `p`. */
  distNearest(p: THREE.Vector3) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i <= this.n; i++) {
      const d = this.pos[i].distanceToSquared(p);
      if (d < bestD) { bestD = d; best = i; }
    }
    return this.cum[best];
  }

  /** Distance along the rail of the first sample where `test` holds, or -1. */
  distWhere(test: (p: THREE.Vector3) => boolean) {
    for (let i = 0; i <= this.n; i++) if (test(this.pos[i])) return this.cum[i];
    return -1;
  }

  frameAt(dist: number, out: RailFrame) {
    const d = THREE.MathUtils.clamp(dist, 0, this.length);
    let lo = 0;
    let hi = this.n;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.cum[mid] <= d) lo = mid;
      else hi = mid;
    }
    const span = this.cum[hi] - this.cum[lo] || 1;
    const k = (d - this.cum[lo]) / span;
    out.pos.lerpVectors(this.pos[lo], this.pos[hi], k);
    out.tan.lerpVectors(this.tan[lo], this.tan[hi], k).normalize();
    out.up.lerpVectors(this.up[lo], this.up[hi], k).normalize();
    return out;
  }

  /** Debug/visual: the rail as a faint dotted line. */
  dots(color: THREE.ColorRepresentation) {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= this.n; i += 4) pts.push(this.pos[i]);
    return new THREE.Points(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.PointsMaterial({ color, size: 0.3 }),
    );
  }
}

export function newFrame(): RailFrame {
  return { pos: new THREE.Vector3(), tan: new THREE.Vector3(), up: new THREE.Vector3() };
}
