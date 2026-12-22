import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

// Hull hit: the picture takes the impact. The whole frame is knocked sideways and springs back in a quick
// damped wobble (horizontal first, the vertical a beat behind), and its colour channels part along the
// knock, red one way and cyan the other, like a print slipping out of register, before snapping back
// together. Smooth and physical rather than noisy, so it reads as a blow to the ship, not a fault.
// The pass only runs while a jolt is going.

const SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uOff: { value: new THREE.Vector2() },
    uSplit: { value: new THREE.Vector2() },
    uZoom: { value: 1 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uOff;
    uniform vec2 uSplit;
    uniform float uZoom;
    varying vec2 vUv;
    void main() {
      // Zoom in a touch while knocked, so the moved frame never shows its edge.
      vec2 uv = (vUv - 0.5) / uZoom + 0.5 + uOff;
      vec4 g = texture2D(tDiffuse, uv);
      float r = texture2D(tDiffuse, uv + uSplit).r;
      float b = texture2D(tDiffuse, uv - uSplit).b;
      gl_FragColor = vec4(r, g.g, b, g.a);
    }`,
};

/** Seconds a jolt lasts. */
const LIFE = 0.55;

export class Jolt {
  readonly pass = new ShaderPass(SHADER);
  private start = -1;
  private power = 0;
  private sx = 1;
  private sy = 1;

  constructor() { this.pass.enabled = false; }

  /** A hit: `power` 1 for a hull hit, more for the hit that breaks the hull. */
  hit(power = 1) {
    this.start = performance.now();
    this.power = power;
    // Which way it's knocked: either side, so it doesn't feel canned.
    this.sx = Math.random() < 0.5 ? -1 : 1;
    this.sy = Math.random() < 0.5 ? -1 : 1;
  }

  /** Set the pass up for this frame (real time, so hit-stop doesn't hold it). */
  update(aspect: number) {
    const t = this.start < 0 ? LIFE : (performance.now() - this.start) / 1000;
    if (t >= LIFE) {
      this.pass.enabled = false;
      return;
    }
    this.pass.enabled = true;
    const a = this.power * Math.exp(-t * 7.5);
    const w = 52; // the wobble's angular speed (rad/s): about 8 swings a second
    const x = a * 0.014 * Math.sin(t * w) * this.sx;
    const y = a * 0.011 * Math.sin(t * w - 1.4) * this.sy * aspect; // in uv, so scale to match x on screen
    const u = this.pass.uniforms;
    (u.uOff.value as THREE.Vector2).set(x, y);
    // Channels part along the knock, a little further than the frame moves.
    (u.uSplit.value as THREE.Vector2).set(x * 0.7, y * 0.7);
    u.uZoom.value = 1 + 2.2 * Math.max(Math.abs(x), Math.abs(y));
  }
}
