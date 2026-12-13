import * as THREE from 'three';

/**
 * Diagnostic overlay (Shift+D): readings only, changes nothing. Over the last second: frame rate and
 * worst frame, steering input by source (range and direction flips), peak shake and rumble, and how
 * much the camera jolts sideways frame to frame (relative to the ship).
 */
export interface DiagSample {
  realDt: number;
  steer: { key: number; mouse: number; pad: number; touch: number };
  shake: number;
  rumble: number;
  camera: THREE.Camera;
  ship: THREE.Vector3;
  fwd: THREE.Vector3;
  up: THREE.Vector3;
}

interface Frame {
  t: number;
  dt: number;
  steer: number[];
  shake: number;
  rumble: number;
  side: number;
}

const right = new THREE.Vector3();
const rel = new THREE.Vector3();

export class Diag {
  private el: HTMLDivElement | null = null;
  private frames: Frame[] = [];
  private shownAt = 0;
  private prevSide: number | null = null;
  private prevVel = 0;
  private last = 0;

  toggle() {
    if (this.el) {
      this.el.remove();
      this.el = null;
      return;
    }
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;left:8px;bottom:56px;z-index:50;font:12px/1.35 ui-monospace,monospace;color:#9ff;background:rgba(0,0,0,0.65);padding:6px 9px;white-space:pre;pointer-events:none';
    document.body.appendChild(d);
    this.el = d;
    this.frames = [];
    this.prevSide = null;
    this.last = 0;
  }

  sample(s: DiagSample) {
    if (!this.el) return;
    // Frame time from the wall clock: the game's own dt is capped, which would hide long frames.
    const now = performance.now();
    const dt = this.last ? (now - this.last) / 1000 : s.realDt;
    this.last = now;
    // Camera's sideways offset from the ship, along the ship's right: its frame-to-frame jolt (change in
    // velocity) is the shudder, separate from steady drift while turning.
    right.crossVectors(s.fwd, s.up).normalize();
    const side = rel.copy(s.camera.position).sub(s.ship).dot(right);
    let jolt = 0;
    if (this.prevSide !== null && dt > 0) {
      const vel = (side - this.prevSide) / dt;
      jolt = Math.abs(vel - this.prevVel);
      this.prevVel = vel;
    }
    this.prevSide = side;
    const st = s.steer;
    this.frames.push({ t: now, dt: dt * 1000, steer: [st.key, st.mouse, st.pad, st.touch], shake: s.shake, rumble: s.rumble, side: jolt });
    while (this.frames.length && now - this.frames[0].t > 1000) this.frames.shift();
    if (now - this.shownAt < 250) return;
    this.shownAt = now;

    const f = this.frames;
    const dts = f.map((x) => x.dt);
    const worst = Math.max(...dts);
    const over = dts.filter((x) => x > 25).length;
    const names = ['keys', 'mouse', 'pad', 'touch'];
    const lines = [`fps ${f.length}   worst ${worst.toFixed(0)}ms   >25ms ${over}`];
    names.forEach((n, i) => {
      const v = f.map((x) => x.steer[i]);
      const lo = Math.min(...v);
      const hi = Math.max(...v);
      let flips = 0;
      for (let k = 1; k < v.length; k++) if (Math.sign(v[k]) !== Math.sign(v[k - 1]) && v[k] !== 0 && v[k - 1] !== 0) flips++;
      if (hi - lo > 0.001 || Math.abs(hi) > 0.001) lines.push(`steer ${n.padEnd(5)} ${lo.toFixed(2)}..${hi.toFixed(2)}  flips ${flips}`);
    });
    lines.push(`shake ${Math.max(...f.map((x) => x.shake)).toFixed(2)}   rumble ${Math.max(...f.map((x) => x.rumble)).toFixed(2)}`);
    lines.push(`camera jolt ${Math.max(...f.map((x) => x.side)).toFixed(1)}`);
    this.el.textContent = lines.join('\n');
  }
}
