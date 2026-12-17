import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Game } from './game';
import { starfield } from './fx';
import { MOBILE } from './config';
import { Perf } from './perf';

// Phones: the scene draws through the composer, which has no MSAA anyway, so the screen's own MSAA only
// costs (it would cover the final copy and the radar). And 60 fps on high-refresh screens: see the loop.
const RATIO = Math.min(devicePixelRatio, 2);

const renderer = new THREE.WebGLRenderer({ antialias: !MOBILE, powerPreference: 'high-performance' });
renderer.setPixelRatio(RATIO);
renderer.setSize(innerWidth, innerHeight);
document.body.prepend(renderer.domElement);

const game = new Game(innerWidth / innerHeight);
game.scene.background = new THREE.Color(0x000000);
const stars = starfield();
game.scene.add(stars);

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(game.scene, game.camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.85, 0.4, 0.05);
composer.addPass(bloom);
composer.addPass(new OutputPass());

addEventListener('resize', () => {
  game.camera.aspect = innerWidth / innerHeight;
  game.camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
});

// Frame and audio readout: #perf on the URL (or built in with VITE_PERF=1, for test builds).
const perf = location.hash === '#perf' || import.meta.env.VITE_PERF === '1' ? new Perf(game, () => renderer.getPixelRatio()) : null;

const clock = new THREE.Clock();
/** On phones, the next frame is due no sooner than this (ms): 60 fps, even on 90 and 120 Hz screens. */
let due = 0;
renderer.setAnimationLoop((now: number) => {
  if (MOBILE) {
    if (now < due - 3) return;
    // Behind by more than a frame (a stall, or a slow phone): start counting again from now.
    due = now - due > 1000 / 60 ? now + 1000 / 60 : due + 1000 / 60;
  }
  perf?.begin(now);
  const dt = Math.min(clock.getDelta(), 1 / 30);
  game.tick(dt);
  stars.position.copy(game.camera.position); // stars at infinity
  bloom.strength = 0.85 + game.bloomBoost;
  game.settleMatrices();
  composer.render();
  game.radar.render(renderer);
  perf?.end();
});

// handy for poking at things from the console
(window as unknown as { game: Game; renderer: THREE.WebGLRenderer }).game = game;
(window as unknown as { renderer: THREE.WebGLRenderer }).renderer = renderer;
