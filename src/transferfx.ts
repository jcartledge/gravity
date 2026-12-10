import * as THREE from 'three';
import type { Body } from './body';
import type { Particles } from './fx';

/**
 * Persistent effects around transfers (one-shot bursts go through Blasts):
 * - Launch window: an updraft of sparks rising off the surface in the destination's colour.
 * - Charging: two counter-rotating rings around the ship that tighten as the burn charges.
 * - Capture: a ring around the destination body that closes in on the ship's orbit on approach.
 */

function circle(segments: number) {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a), Math.sin(a), 0));
  }
  return new THREE.BufferGeometry().setFromPoints(pts);
}

function additive(color: THREE.ColorRepresentation) {
  return new THREE.LineBasicMaterial({ color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
}

const Z = new THREE.Vector3(0, 0, 1);
const tmp = new THREE.Vector3();
const tmp2 = new THREE.Vector3();
const tmpV = new THREE.Vector3();
const q = new THREE.Quaternion();

export class TransferFx {
  private chargeRings: THREE.LineLoop[] = [];
  private captureRings: THREE.LineLoop[] = [];
  private spin = 0;
  private updraftAcc = 0;

  constructor(scene: THREE.Scene, private particles: Particles) {
    const g = circle(64);
    for (let i = 0; i < 2; i++) {
      const r = new THREE.LineLoop(g, additive(0xffffff));
      r.visible = false;
      this.chargeRings.push(r);
      scene.add(r);
    }
    const big = circle(160);
    for (let i = 0; i < 2; i++) {
      const r = new THREE.LineLoop(big, additive(0xffffff));
      r.visible = false;
      this.captureRings.push(r);
      scene.add(r);
    }
  }

  /**
   * Inside an open launch window. `charge` is 0..1. Sparks rise from the ground around the
   * ship, thicker as the burn charges; the rings close in around the hull.
   */
  window(dt: number, body: Body, color: THREE.Color, pos: THREE.Vector3, fwd: THREE.Vector3, up: THREE.Vector3, charge: number) {
    this.spin += dt * (1.5 + charge * 8);
    this.updraftAcc += dt * (35 + charge * 160);
    const right = tmp2.crossVectors(fwd, up).normalize();
    while (this.updraftAcc >= 1) {
      this.updraftAcc -= 1;
      // Spawn on the ground in a patch around (and mostly ahead of) the ship.
      const a = (Math.random() * 2 - 1) * 22;
      const b = (Math.random() * 1.6 - 0.4) * 30;
      tmp.copy(pos).addScaledVector(right, a).addScaledVector(fwd, b).sub(body.center).setLength(body.radius + 0.2).add(body.center);
      const n = tmpV.copy(tmp).sub(body.center).normalize();
      n.multiplyScalar(6 + Math.random() * 10 + charge * 18);
      this.particles.emit(tmp, n, color, 1 + Math.random() * 0.8, 0.3);
    }

    const on = charge > 0.01;
    for (let i = 0; i < this.chargeRings.length; i++) {
      const r = this.chargeRings[i];
      r.visible = on;
      if (!on) continue;
      const m = r.material as THREE.LineBasicMaterial;
      m.color.copy(i === 0 ? color : TransferFx.white);
      m.opacity = Math.min(1, charge * 1.6) * (i === 0 ? 1 : 0.6);
      const radius = THREE.MathUtils.lerp(7 + i * 2, 1.8 + i * 0.5, charge);
      r.position.copy(pos).addScaledVector(fwd, 1.2 - i * 0.8);
      q.setFromUnitVectors(Z, fwd);
      r.quaternion.copy(q);
      r.rotateZ(this.spin * (i === 0 ? 1 : -1.4));
      r.scale.setScalar(radius);
    }
  }

  /**
   * Approaching `body` with progress k (0 far, 1 captured). Two rings around the body,
   * facing the ship, close from wide orbit down to the ship's altitude band.
   */
  capture(body: Body, shipPos: THREE.Vector3, k: number) {
    const n = tmp.copy(shipPos).sub(body.center).normalize();
    q.setFromUnitVectors(Z, n);
    for (let i = 0; i < this.captureRings.length; i++) {
      const r = this.captureRings[i];
      r.visible = k > 0.001;
      if (!r.visible) continue;
      const kk = THREE.MathUtils.clamp(k * 1.15 - i * 0.15, 0, 1);
      // A ring of radius rr on a sphere of radius R sits at height sqrt(R² - rr²) above the centre:
      // slide it along the axis so it lies on a shell around the planet, closing toward the ship.
      const shell = body.radius + body.altMax * (1 - kk) + 6 * (1 - kk);
      const rr = shell * THREE.MathUtils.lerp(0.98, 0.12, kk * kk);
      const h = Math.sqrt(Math.max(0, shell * shell - rr * rr));
      r.position.copy(body.center).addScaledVector(n, h);
      r.quaternion.copy(q);
      r.scale.setScalar(rr);
      const m = r.material as THREE.LineBasicMaterial;
      m.color.copy(i === 0 ? body.color : TransferFx.white);
      m.opacity = Math.sin(Math.PI * Math.min(1, kk * 1.05)) * (i === 0 ? 0.9 : 0.5) + 0.05;
    }
  }

  hideCharge() {
    for (const r of this.chargeRings) r.visible = false;
  }

  hideCapture() {
    for (const r of this.captureRings) r.visible = false;
  }

  private static white = new THREE.Color(0xffffff);
}
