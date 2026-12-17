import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Game } from './game';
import { starfield } from './fx';
import { MOBILE } from './config';

// Phones: the GPU is the limit, and it heats up and slows down over a few minutes of play. Render at
// most 1.5x, without MSAA on the screen (the scene draws through the composer, which never had it), and
// at 60 fps on high-refresh screens. The resolution also drops on its own if frames run long (see `fit`).
const MAX_RATIO = Math.min(devicePixelRatio, MOBILE ? 1.5 : 2);
const MIN_RATIO = Math.min(MAX_RATIO, 1);
let ratio = MAX_RATIO;

const renderer = new THREE.WebGLRenderer({ antialias: !MOBILE, powerPreference: 'high-performance' });
renderer.setPixelRatio(ratio);
renderer.setSize(innerWidth, innerHeight);
document.body.prepend(renderer.domElement);

const game = new Game(innerWidth / innerHeight);
game.scene.background = new THREE.Color(0x000000);
const stars = starfield();
game.scene.add(stars);

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(game.scene, game.camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.85, 0.4, 0.05);
// The glow's reach is counted in its own pixels: keep it at the top resolution, so dropping the
// render resolution doesn't make everything glow wider.
const bloomSize = bloom.setSize.bind(bloom);
bloom.setSize = () => bloomSize(innerWidth * MAX_RATIO, innerHeight * MAX_RATIO);
composer.addPass(bloom);
composer.addPass(new OutputPass());

const resize = () => {
  game.camera.aspect = innerWidth / innerHeight;
  game.camera.updateProjectionMatrix();
  renderer.setPixelRatio(ratio);
  renderer.setSize(innerWidth, innerHeight);
  composer.setPixelRatio(ratio);
  composer.setSize(innerWidth, innerHeight);
};
addEventListener('resize', resize);

/**
 * Adaptive resolution: over each couple of seconds of play, if frames average well under 60 fps, step
 * the resolution down; after a long run of full-speed frames, try a step back up. Long gaps (a hidden
 * tab, a stall) don't count.
 */
const fit = { t: 0, n: 0, good: 0 };
function adapt(dt: number) {
  if (dt > 0.25) return;
  fit.t += dt;
  fit.n++;
  if (fit.t < 2) return;
  const avg = fit.t / fit.n;
  fit.t = fit.n = 0;
  if (avg > 1 / 48 && ratio > MIN_RATIO) {
    ratio = Math.max(MIN_RATIO, ratio - 0.25);
    fit.good = 0;
    resize();
  } else if (avg < 1 / 57) {
    if (++fit.good >= 10 && ratio < MAX_RATIO) {
      ratio = Math.min(MAX_RATIO, ratio + 0.25);
      fit.good = 0;
      resize();
    }
  } else fit.good = 0;
}

const clock = new THREE.Clock();
/** On phones, the next frame is due no sooner than this (ms): 60 fps, even on 90 and 120 Hz screens. */
let due = 0;
renderer.setAnimationLoop((now: number) => {
  if (MOBILE) {
    if (now < due - 3) return;
    // Behind by more than a frame (a stall, or a slow phone): start counting again from now.
    due = now - due > 1000 / 60 ? now + 1000 / 60 : due + 1000 / 60;
  }
  const raw = clock.getDelta();
  adapt(raw);
  const dt = Math.min(raw, 1 / 30);
  game.tick(dt);
  stars.position.copy(game.camera.position); // stars at infinity
  bloom.strength = 0.85 + game.bloomBoost;
  game.settleMatrices();
  composer.render();
  game.radar.render(renderer);
});

// handy for poking at things from the console
(window as unknown as { game: Game; renderer: THREE.WebGLRenderer }).game = game;
(window as unknown as { renderer: THREE.WebGLRenderer }).renderer = renderer;
