import * as THREE from 'three';
import type { Body } from './body';
import { orient, tangentToward } from './sphere';

/**
 * The core's big attack: a strike called down on a spot on the ground. A ring closes in on the spot and a
 * thin aim line brightens between the source and it, then it lands (the game does the bang). Telegraphed,
 * so you can always see where it'll fall and get out of the way.
 */
export interface Strike {
  body: Body;
  u: THREE.Vector3;
  /** Where it comes from, in world space. */
  src: THREE.Vector3;
  t: number;
  T: number;
  r: number;
  ring: THREE.LineLoop;
  inner: THREE.LineLoop;
  beam: THREE.Line;
}

const N = 48;
const circle = new THREE.BufferGeometry().setFromPoints(
  Array.from({ length: N }, (_, i) => new THREE.Vector3(Math.cos((i / N) * Math.PI * 2), 0, Math.sin((i / N) * Math.PI * 2))),
);
const additive = (color: THREE.ColorRepresentation) =>
  new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });

export class Strikes {
  list: Strike[] = [];
  constructor(private scene: THREE.Scene) {}

  add(body: Body, u: THREE.Vector3, src: THREE.Vector3, T: number, r: number, color: THREE.ColorRepresentation) {
    const ring = new THREE.LineLoop(circle, additive(color));
    const inner = new THREE.LineLoop(circle, additive(0xffffff));
    const beam = new THREE.Line(new THREE.BufferGeometry().setFromPoints([src, body.worldPos(u, 0, new THREE.Vector3())]), additive(color));
    const g = body.worldPos(u, 0.25, new THREE.Vector3());
    const up = body.upAt(u, new THREE.Vector3());
    const f = tangentToward(u, new THREE.Vector3(0, 1, 0), new THREE.Vector3());
    for (const o of [ring, inner]) {
      o.position.copy(g);
      orient(o, up, f);
    }
    inner.scale.setScalar(r);
    this.scene.add(ring, inner, beam);
    this.list.push({ body, u: u.clone(), src: src.clone(), t: 0, T, r, ring, inner, beam });
  }

  /** Close the rings in; `land` is called for each strike as it hits. */
  update(dt: number, land: (s: Strike) => void) {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const s = this.list[i];
      s.t += dt;
      const k = Math.min(1, s.t / s.T);
      s.ring.scale.setScalar(s.r * (1 + 2.5 * (1 - k) ** 2));
      s.ring.rotation.y += dt * 2;
      (s.ring.material as THREE.LineBasicMaterial).opacity = 0.25 + 0.75 * k;
      // The inner mark blinks faster as it comes due.
      (s.inner.material as THREE.LineBasicMaterial).opacity = (0.3 + 0.5 * k) * (Math.sin(s.t * (8 + 24 * k)) > 0 ? 1 : 0.35);
      (s.beam.material as THREE.LineBasicMaterial).opacity = 0.04 + 0.4 * k * k;
      if (k < 1) continue;
      this.remove(i);
      land(s);
    }
  }

  private remove(i: number) {
    const s = this.list[i];
    this.scene.remove(s.ring, s.inner, s.beam);
    for (const o of [s.ring, s.inner, s.beam]) (o.material as THREE.Material).dispose();
    s.beam.geometry.dispose();
    this.list.splice(i, 1);
  }

  clear() {
    for (let i = this.list.length - 1; i >= 0; i--) this.remove(i);
  }
}
