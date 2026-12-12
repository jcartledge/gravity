import * as THREE from 'three';

export interface RailFrame {
  pos: THREE.Vector3;
  tan: THREE.Vector3;
  up: THREE.Vector3;
}

const SAMPLES = 400;

/**
 * Cubic Bezier rail with arc-length lookup and a smooth "up" frame
 * (parallel-transported from the launch normal, blended into the arrival
 * body's radial up near the end so the handoff to surface flight is seamless).
 */
export class Rail {
  readonly length: number;
  private pos: THREE.Vector3[] = [];
  private tan: THREE.Vector3[] = [];
  private up: THREE.Vector3[] = [];
  private cum: number[] = [];

  /** `arrivalSign` is -1 when arriving inside a hollow, where up points at the centre. */
  constructor(p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3, upStart: THREE.Vector3, arrivalCenter: THREE.Vector3, arrivalSign = 1) {
    const curve = new THREE.CubicBezierCurve3(p0.clone(), p1.clone(), p2.clone(), p3.clone());
    let total = 0;
    let prevUp = upStart.clone();
    const radial = new THREE.Vector3();
    const cross = new THREE.Vector3();
    for (let i = 0; i <= SAMPLES; i++) {
      const t = i / SAMPLES;
      const p = curve.getPoint(t);
      const tg = curve.getTangent(t).normalize();
      // parallel transport (projection approximation — fine at this sample density)
      const up = prevUp.clone().addScaledVector(tg, -prevUp.dot(tg)).normalize();
      prevUp = up.clone();
      // Roll (about the tangent) toward the arrival body's radial up, spread over most of the
      // rail. Rotating rather than lerping avoids flips when the two ups are nearly opposite.
      radial.copy(p).sub(arrivalCenter).multiplyScalar(arrivalSign);
      radial.addScaledVector(tg, -radial.dot(tg)).normalize();
      const angle = Math.atan2(cross.crossVectors(up, radial).dot(tg), up.dot(radial));
      const w = THREE.MathUtils.smoothstep(t, 0.1, 0.97);
      const blended = up.clone().applyAxisAngle(tg, angle * w);
      if (i > 0) total += p.distanceTo(this.pos[i - 1]);
      this.pos.push(p);
      this.tan.push(tg);
      this.up.push(blended);
      this.cum.push(total);
    }
    this.length = total;
  }

  frameAt(dist: number, out: RailFrame) {
    const d = THREE.MathUtils.clamp(dist, 0, this.length);
    let lo = 0;
    let hi = SAMPLES;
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
    for (let i = 0; i <= SAMPLES; i += 4) pts.push(this.pos[i]);
    return new THREE.Points(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.PointsMaterial({ color, size: 0.3 }),
    );
  }
}

export function newFrame(): RailFrame {
  return { pos: new THREE.Vector3(), tan: new THREE.Vector3(), up: new THREE.Vector3() };
}
