import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Game } from './game';
import { starfield } from './fx';
import { MOBILE } from './config';
import { Perf } from './perf';

// Phones render at 1x: about a quarter of the pixels of 2x, for the GPU to fill and for bloom to blur, and
// an integer scale (fractional ones like 1.5x look worse than either). Without the screen's own MSAA,
// which only ever covered the final copy and the radar (the scene draws through the composer, which has
// none). And 60 fps on high-refresh screens: see the loop.
const RATIO = MOBILE ? 1 : Math.min(devicePixelRatio, 2);
/**
 * The glow's reach is counted in its own pixels, so at 1x it spreads twice as far across the screen:
 * phones get it gentler and tighter to look like the 2x glow.
 */
const GLOW = MOBILE ? 0.6 : 0.85;
const GLOW_RADIUS = MOBILE ? 0.3 : 0.4;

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
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), GLOW, GLOW_RADIUS, 0.05);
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
  perf?.raf(now);
  if (MOBILE && perf?.mode !== 'no fps cap') {
    if (now < due - 3) return;
    // Behind by more than a frame (a stall, or a slow phone): start counting again from now.
    due = now - due > 1000 / 60 ? now + 1000 / 60 : due + 1000 / 60;
  }
  perf?.begin(now);
  const dt = Math.min(clock.getDelta(), 1 / 30);
  game.tick(dt);
  stars.position.copy(game.camera.position); // stars at infinity
  bloom.strength = GLOW + game.bloomBoost;
  game.settleMatrices();
  // The readout's test modes take parts of the drawing away, to see which part the frame time goes to.
  const mode = perf?.mode ?? 'full';
  bloom.enabled = mode !== 'no bloom';
  if (mode === 'scene only') renderer.render(game.scene, game.camera);
  else if (mode !== 'draw nothing') composer.render();
  if (mode !== 'draw nothing') game.radar.render(renderer);
  perf?.end();
});

// handy for poking at things from the console
(window as unknown as { game: Game; renderer: THREE.WebGLRenderer }).game = game;
(window as unknown as { renderer: THREE.WebGLRenderer }).renderer = renderer;
