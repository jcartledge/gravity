import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Game } from './game';
import { starfield } from './fx';

const renderer = new THREE.WebGLRenderer({ antialias: true });
// 1.5 at most: on hi-dpi screens full-resolution bloom costs far more than it shows.
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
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

const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 1 / 30);
  game.update(dt);
  stars.position.copy(game.camera.position); // stars at infinity
  bloom.strength = 0.85 + game.bloomBoost;
  composer.render();
  game.radar.render(renderer);
});

// handy for poking at things from the console
(window as unknown as { game: Game; renderer: THREE.WebGLRenderer }).game = game;
(window as unknown as { renderer: THREE.WebGLRenderer }).renderer = renderer;
