import * as THREE from 'three';
import { Body } from './body';
import { populate } from './structures';

// The v0 system: five bodies and directed routes between them. Each route has its own warp key
// on the departure body, so every jump (including the way back) has to be earned once.

export function createWorld() {
  const bodies = [
    new Body({ name: 'Kettle', center: new THREE.Vector3(0, 0, 0), radius: 120, gravity: 1.0, color: 0x2affc0, detail: 18,
      roster: { count: 6, weights: { drone: 4, lancer: 2, spinner: 1 } },
      features: { pylonClusters: 4, turrets: 6, depots: 6 } }),
    new Body({ name: 'Halo', center: new THREE.Vector3(511, 133, -378), radius: 80, gravity: 2.2, color: 0xffa040, detail: 7,
      roster: { count: 9, weights: { drone: 2, lancer: 2, spinner: 2, dasher: 3 } },
      features: { pylonClusters: 3, turrets: 10, depots: 5 } }),
    new Body({ name: 'Mire', center: new THREE.Vector3(-480, -150, -450), radius: 150, gravity: 0.6, color: 0x8a7bff, detail: 14,
      roster: { count: 8, weights: { drone: 3, lancer: 2, spinner: 2 } },
      features: { pylonClusters: 6, turrets: 8, depots: 7 } }),
    new Body({ name: 'Vane', center: new THREE.Vector3(40, -80, -950), radius: 100, gravity: 1.5, color: 0x5ad0ff, detail: 10,
      roster: { count: 9, weights: { lancer: 3, dasher: 2, spinner: 2, drone: 2 } },
      features: { pylonClusters: 5, turrets: 12, depots: 6 } }),
    new Body({ name: 'Crown', center: new THREE.Vector3(560, 240, -1250), radius: 60, gravity: 3.0, color: 0xff4a6a, detail: 6,
      roster: { count: 10, weights: { spinner: 3, dasher: 3, lancer: 3 } },
      features: { pylonClusters: 2, turrets: 12, depots: 4 } }),
  ];
  const by = Object.fromEntries(bodies.map((b) => [b.name, b]));
  const routes: [string, string][] = [
    ['Kettle', 'Halo'], ['Kettle', 'Mire'],
    ['Halo', 'Kettle'], ['Halo', 'Vane'],
    ['Mire', 'Kettle'], ['Mire', 'Vane'],
    ['Vane', 'Halo'], ['Vane', 'Mire'], ['Vane', 'Crown'],
    ['Crown', 'Vane'],
  ];
  for (const [a, b] of routes) by[a].links.push({ from: by[a], to: by[b], open: false, key: null });

  const start = bodies[0];
  const startU = new THREE.Vector3(0, 1, 0);
  for (const b of bodies) {
    const neighbours = bodies.filter((o) => o !== b && (o.links.some((l) => l.to === b) || b.links.some((l) => l.to === o)));
    populate(b, neighbours, b.features, b === start ? [startU] : []);
  }
  return { bodies, start, startU };
}
