import * as THREE from 'three';
import type { Body } from './body';
import { damp } from './sphere';

// Bomb cam: a small window bottom-left that rides behind the newest bomb down to its target, holds on the
// blast for a beat, then closes. It draws the main scene again from its own camera, straight to the screen
// (no glow), into the rectangle of its frame in the HUD, so CSS places it (safe areas and all).

/** What the cam follows: a bomb's live position and velocity, and whether it has gone off. */
export interface Tracked {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  done: boolean;
}

const BACK = 7; // behind the bomb, along its ground track
const UP = 3; // above it
const LEAD = 4; // look this far ahead along its flight, so the ground it's falling to fills the view
const HOLD = 1.4; // seconds on the blast before the window closes

const up = new THREE.Vector3();
const u = new THREE.Vector3();
const h = new THREE.Vector3();
const want = new THREE.Vector3();

export class BombCam {
  readonly camera = new THREE.PerspectiveCamera(58, 1.25, 0.1, 1200);
  private frame = document.createElement('div');
  private bomb: Tracked | null = null;
  private body: Body | null = null;
  private offset = new THREE.Vector3();
  private look = new THREE.Vector3();
  private impact = new THREE.Vector3();
  private fresh = true;
  /** Seconds left on the blast; < 0 while a bomb is still falling (or nothing to show). */
  private hold = -1;
  private open = false;

  constructor() {
    this.frame.id = 'bombcam';
    this.frame.innerHTML = '<span>bomb cam</span>';
    document.getElementById('hud')?.appendChild(this.frame);
  }

  /** A bomb has just been dropped: cut to it (a second one while the first is falling takes over). */
  follow(bomb: Tracked, body: Body) {
    if (this.bomb && !this.bomb.done && this.body === body) this.fresh = false;
    else this.fresh = true;
    this.bomb = bomb;
    this.body = body;
    this.hold = -1;
    this.show(true);
  }

  /** Leaving the world (or starting over): close at once. */
  close() {
    this.bomb = null;
    this.show(false);
  }

  private show(on: boolean) {
    if (on === this.open) return;
    this.open = on;
    this.frame.classList.toggle('on', on);
  }

  update(dt: number) {
    const b = this.bomb, body = this.body;
    if (!b || !body) return;
    body.locate(b.pos, u);
    body.upAt(u, up);
    if (!b.done) {
      // Behind and above, along its track over the ground; the offset is smoothed rather than the
      // position, so a fast bomb never outruns the camera.
      h.copy(b.vel).addScaledVector(up, -b.vel.dot(up));
      if (h.lengthSq() < 1e-6) h.copy(this.offset).negate().addScaledVector(up, -this.offset.dot(up));
      h.normalize();
      want.copy(h).multiplyScalar(-BACK).addScaledVector(up, UP);
      const k = this.fresh ? 1 : damp(6, dt);
      this.offset.lerp(want, k);
      this.camera.position.copy(b.pos).add(this.offset);
      want.copy(b.vel).normalize().multiplyScalar(LEAD).add(b.pos);
      this.look.lerp(want, this.fresh ? 1 : damp(10, dt));
      this.camera.up.copy(up);
      this.impact.copy(b.pos);
      this.fresh = false;
    } else {
      if (this.hold < 0) this.hold = HOLD;
      this.hold -= dt;
      // Ease back and up off the blast, still looking at it.
      this.camera.position.addScaledVector(up, dt * 4).addScaledVector(this.offset, dt * 0.25);
      this.look.lerp(this.impact, damp(6, dt));
      if (this.hold <= 0) { this.close(); return; }
    }
    this.camera.lookAt(this.look);
  }

  /** Draw over the main frame, into the frame's box, leaving out `hide` (things that only make sense from the ship). */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, hide: THREE.Object3D[] = []) {
    if (!this.open) return;
    const r = this.frame.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const canvas = renderer.domElement;
    // Inside the frame's border.
    const bw = 1;
    const x = r.left + bw, w = r.width - bw * 2, hgt = r.height - bw * 2;
    const y = canvas.clientHeight - r.bottom + bw;
    if (Math.abs(this.camera.aspect - w / hgt) > 1e-3) {
      this.camera.aspect = w / hgt;
      this.camera.updateProjectionMatrix();
    }
    renderer.autoClear = false;
    renderer.setScissorTest(true);
    renderer.setScissor(x, y, w, hgt);
    renderer.setViewport(x, y, w, hgt);
    renderer.clear(true, true, false);
    const was = hide.map((o) => o.visible);
    for (const o of hide) o.visible = false;
    renderer.render(scene, this.camera);
    hide.forEach((o, i) => (o.visible = was[i]));
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, canvas.clientWidth, canvas.clientHeight);
    renderer.autoClear = true;
  }
}
