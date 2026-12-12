import * as THREE from 'three';
import { Body } from './body';
import { addSocket, populate, windowAxis } from './structures';
import { tangentToward } from './sphere';

// The v0 system: five bodies and directed routes between them. Each route has its own warp key
// on the departure body, so every jump (including the way back) has to be earned once.

export function createWorld() {
  const bodies = [
    new Body({ name: 'Kettle', center: new THREE.Vector3(0, 0, 0), radius: 120, gravity: 1.0, color: 0x2affc0, detail: 18,
      tier: 0, gift: 'spread',
      roster: { count: 6, weights: { drone: 4, lancer: 2 } },
      features: { pylonClusters: 4, turrets: 6, depots: 6 } }),
    new Body({ name: 'Halo', center: new THREE.Vector3(511, 133, -378), radius: 80, gravity: 2.2, color: 0xffa040, detail: 7,
      tier: 1, gift: 'pierce',
      // speed: swarms and dashers
      roster: { count: 8, weights: { leech: 3, dasher: 3, drone: 2, lancer: 1 } },
      features: { pylonClusters: 3, turrets: 10, depots: 5 } }),
    new Body({ name: 'Mire', center: new THREE.Vector3(-480, -150, -450), radius: 150, gravity: 0.6, color: 0x8a7bff, detail: 14,
      tier: 1, gift: 'blast',
      // the minefield: mines, bursting orbs, things that split
      roster: { count: 8, weights: { minelayer: 3, splitter: 3, drone: 2, lancer: 1 } },
      features: { pylonClusters: 6, turrets: 8, depots: 7, hatch: true } }),
    new Body({ name: 'Vane', center: new THREE.Vector3(40, -80, -950), radius: 100, gravity: 1.5, color: 0x5ad0ff, detail: 10,
      tier: 2, gift: 'seek',
      roster: { count: 9, weights: { lancer: 3, spinner: 2, dasher: 2, minelayer: 1, leech: 1 } },
      features: { pylonClusters: 5, turrets: 12, depots: 6 } }),
    new Body({ name: 'Crown', center: new THREE.Vector3(894, 445, -1443), radius: 240, gravity: 3.0, color: 0xff4a6a, detail: 26,
      tier: 3,
      // The goal, a giant: broad rings with dark gaps, visible far off from the start and looming larger as you get closer.
      rings: { tilt: 0.9, heading: -0.4, dust: 1500, seed: 11, bands: [ // tilted to open toward Kettle
        { inner: 1.3, outer: 1.6, hoops: 26, strength: 0.12 },
        { inner: 1.67, outer: 2.0, hoops: 34, strength: 0.18 },
        { inner: 2.06, outer: 2.15, hoops: 8, strength: 0.08 },
      ] },
      roster: { count: 12, weights: { spinner: 2, dasher: 2, lancer: 2, leech: 2, minelayer: 2, splitter: 1 } },
      features: { pylonClusters: 6, turrets: 30, depots: 10 } }),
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

  // Crown's ring: a socket for every route, round a pole on the far side from where you arrive (the
  // Vane window), well clear of the key fort there. Anything already standing on the ring or the pole
  // is cleared away.
  const crown = by.Crown;
  const pole = windowAxis(crown, by.Vane).negate();
  const angle = THREE.MathUtils.degToRad(22);
  const e1 = tangentToward(pole, new THREE.Vector3(0, 1, 0), new THREE.Vector3());
  const spots = routes.map((_, i) => {
    const dir = e1.clone().applyAxisAngle(pole, (i / routes.length) * Math.PI * 2);
    return pole.clone().applyAxisAngle(new THREE.Vector3().crossVectors(pole, dir).normalize(), angle);
  });
  const arc = (a: THREE.Vector3, b: THREE.Vector3) => a.angleTo(b) * crown.radius;
  for (const s of crown.structures) {
    const inRing = Math.abs(s.u.angleTo(pole) - angle) * crown.radius < 7;
    if (inRing || arc(s.u, pole) < 14 || spots.some((p) => arc(s.u, p) < 14)) {
      s.alive = false;
      crown.group.remove(s.mesh);
    }
  }
  crown.structures = crown.structures.filter((s) => s.alive);
  const links = bodies.flatMap((b) => b.links);
  const loop: THREE.Vector3[] = [];
  for (let i = 0; i < 160; i++) {
    const dir = e1.clone().applyAxisAngle(pole, (i / 160) * Math.PI * 2);
    const u = pole.clone().applyAxisAngle(new THREE.Vector3().crossVectors(pole, dir).normalize(), angle);
    loop.push(u.multiplyScalar(crown.orbit(0.15)));
  }
  const line = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(loop),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false }));
  crown.group.add(line);
  crown.ring = { axis: pole, angle, sockets: links.map((l, i) => addSocket(crown, spots[i], l)), line, armed: false, cleared: false };

  // Mire is hollow. A hatch on the surface (see populate) seals a hole through the shell; under
  // it, the inside face of the shell is a world of its own, with caches worth the detour.
  const mire = by.Mire;
  const hatch = mire.structures.find((s) => s.kind === 'hatch');
  if (!hatch) return { bodies, start, startU };
  const hollow = new Body({ name: 'Hollow', center: mire.center, radius: 128, gravity: 1.1, color: 0xff7ae0, detail: 9,
    tier: 2, inverted: true,
    roster: { count: 5, weights: { leech: 2, drone: 2, spinner: 1 } },
    features: { pylonClusters: 3, turrets: 7, depots: 3, caches: 6 } });
  mire.interior = hollow;
  hollow.shell = mire;
  // The way back out is right under the hatch, so you surface where you went in.
  const exit = hatch.u.clone();
  mire.holes.push({ u: hatch.u.clone(), to: hollow, open: false, hatch });
  hollow.holes.push({ u: exit, to: mire, open: true });
  populate(hollow, [], hollow.features, [exit]);
  bodies.push(hollow);
  return { bodies, start, startU };
}
