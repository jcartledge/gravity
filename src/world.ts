import * as THREE from 'three';
import { Body, type CoreFight } from './body';
import { addAnchor, addBeacon, addFort, addMaster, addMasterFort, addVent, populate, windowAxis } from './structures';
import { tangentToward } from './sphere';

// The v0 system: five bodies and directed routes between them. Each route has its own warp key
// on the departure body, so every jump (including the way back) has to be earned once.

export function createWorld() {
  const bodies = [
    new Body({ name: 'Kettle', center: new THREE.Vector3(0, 0, 0), radius: 120, gravity: 1.0, color: 0x2affc0, detail: 18,
      tier: 0,
      roster: { count: 6, weights: { drone: 4, lancer: 2 }, waves: { first: 0, every: 9 } },
      features: { pylonClusters: 4, turrets: 6, depots: 6 } }),
    new Body({ name: 'Halo', center: new THREE.Vector3(950, 160, -770), radius: 80, gravity: 2.2, color: 0xffa040, detail: 7,
      tier: 2,
      // speed: swarms and dashers (pierce turns up here), a spinner now and then
      roster: { count: 8, weights: { leech: 3, dasher: 3, drone: 2, lancer: 1, spinner: 1 }, waves: { first: 3, every: 9 } },
      features: { pylonClusters: 3, turrets: 10, depots: 5 } }),
    new Body({ name: 'Mire', center: new THREE.Vector3(300, -60, -520), radius: 150, gravity: 0.6, color: 0x8a7bff, detail: 14,
      tier: 1,
      // the minefield: mines, bursting orbs, things that split
      roster: { count: 8, weights: { minelayer: 3, splitter: 3, drone: 2, lancer: 1 }, waves: { first: 3, every: 9 } },
      features: { pylonClusters: 6, turrets: 4, depots: 7, hatch: true } }),
    new Body({ name: 'Vane', center: new THREE.Vector3(260, -40, -1190), radius: 100, gravity: 1.5, color: 0x5ad0ff, detail: 10,
      tier: 2,
      // spinners (seek turns up here), with the Mire's mines and splitters carried over; no dashers yet
      roster: { count: 9, weights: { lancer: 3, spinner: 3, minelayer: 1, splitter: 1, drone: 1, leech: 1 }, waves: { first: 3, every: 9 } },
      features: { pylonClusters: 5, turrets: 12, depots: 6 } }),
    new Body({ name: 'Crown', center: new THREE.Vector3(894, 445, -1443), radius: 240, gravity: 3.0, color: 0xff4a6a, detail: 26,
      tier: 3,
      // The goal, a giant: broad rings with dark gaps, visible far off from the start and looming larger as you get closer.
      rings: { tilt: 0.9, heading: -0.4, dust: 1500, seed: 11, bands: [ // tilted to open toward Kettle
        { inner: 1.3, outer: 1.6, hoops: 26, strength: 0.2 },
        { inner: 1.67, outer: 2.0, hoops: 34, strength: 0.29 },
        { inner: 2.06, outer: 2.15, hoops: 8, strength: 0.13 },
      ] },
      roster: { count: 12, weights: { spinner: 2, dasher: 2, lancer: 2, leech: 2, minelayer: 2, splitter: 1 }, waves: { first: 3, every: 9 } },
      features: { pylonClusters: 6, turrets: 30, depots: 10 } }),
  ];
  const by = Object.fromEntries(bodies.map((b) => [b.name, b]));
  const routes: [string, string][] = [
    // Kettle opens onto Mire; Mire forks to Vane and Halo, and both lead on to Crown. Every way back too.
    ['Kettle', 'Mire'],
    ['Mire', 'Kettle'], ['Mire', 'Vane'], ['Mire', 'Halo'],
    ['Vane', 'Mire'], ['Vane', 'Crown'],
    ['Halo', 'Mire'], ['Halo', 'Crown'],
    ['Crown', 'Vane'], ['Crown', 'Halo'],
  ];
  for (const [a, b] of routes) by[a].links.push({ from: by[a], to: by[b], open: false, key: null });

  const start = bodies[0];
  const startU = new THREE.Vector3(0, 1, 0);
  for (const b of bodies) {
    const neighbours = bodies.filter((o) => o !== b && (o.links.some((l) => l.to === b) || b.links.some((l) => l.to === o)));
    populate(b, neighbours, b.features, b === start ? [startU] : []);
  }

  // Crown's master key, on a pole on the far side from the Vane window (the Halo window is ~40° from that), well clear
  // of the key fort there, ringed by a beacon for every route. Anything already standing there is
  // cleared away.
  const crown = by.Crown;
  const pole = windowAxis(crown, by.Vane).negate();
  const angle = 30 / crown.radius;
  const e1 = tangentToward(pole, new THREE.Vector3(0, 1, 0), new THREE.Vector3());
  const spots = routes.map((_, i) => {
    const dir = e1.clone().applyAxisAngle(pole, (i / routes.length) * Math.PI * 2);
    return pole.clone().applyAxisAngle(new THREE.Vector3().crossVectors(pole, dir).normalize(), angle);
  });
  const arc = (a: THREE.Vector3, b: THREE.Vector3) => a.angleTo(b) * crown.radius;
  for (const s of crown.structures) {
    if (arc(s.u, pole) < 62) {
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
  const master = addMaster(crown, pole);
  addMasterFort(crown, master, angle * crown.radius);
  crown.ring = { axis: pole, angle, beacons: links.map((l, i) => addBeacon(crown, spots[i], l, master)), master, line, armed: false, cleared: false };

  const fight = buildFight(by.Kettle, bodies);

  // Mire is hollow. A hatch on the surface (see populate) seals a hole through the shell; under
  // it, the inside face of the shell is a world of its own: a swarm of enemies, a few carrying powerups, and bombs to restock.
  const mire = by.Mire;
  const hatch = mire.structures.find((s) => s.kind === 'hatch');
  if (!hatch) return { bodies, start, startU, fight };
  const hollow = new Body({ name: 'Hollow', center: mire.center, radius: 128, gravity: 1.1, color: 0xff7ae0, detail: 9,
    tier: 2, inverted: true,
    roster: { count: 11, weights: { dasher: 3, leech: 3, lancer: 2, drone: 2, spinner: 2, splitter: 1 } },
    features: { pylonClusters: 3, turrets: 7, depots: 3, prizes: 6, bombSpots: 3 } });
  mire.interior = hollow;
  hollow.shell = mire;
  // The way back out is right under the hatch, so you surface where you went in.
  const exit = hatch.u.clone();
  mire.holes.push({ u: hatch.u.clone(), to: hollow, open: false, hatch });
  hollow.holes.push({ u: exit, to: mire, open: true });
  populate(hollow, [], hollow.features, [exit]);
  bodies.push(hollow);
  return { bodies, start, startU, fight };
}

/** Points spread evenly over a sphere (golden spiral), turned by `twist`. */
function spread(n: number, twist: number) {
  const golden = Math.PI * (3 - Math.sqrt(5));
  return Array.from({ length: n }, (_, i) => {
    const y = 1 - ((i + 0.5) / n) * 2;
    const r = Math.sqrt(1 - y * y);
    const t = golden * i + twist;
    return new THREE.Vector3(Math.cos(t) * r, y, Math.sin(t) * r);
  });
}

/**
 * Inside Kettle: the chamber (the inner face of its shell) with the anchors on its wall, and the core at
 * the centre, small and shielded until the anchors are down.
 */
function buildFight(kettle: Body, bodies: Body[]): CoreFight {
  const hot = new THREE.Color(0xff8a3a);
  const chamber = new Body({ name: 'Crucible', center: kettle.center, radius: 112, gravity: 1.0, color: 0x2affc0, detail: 12,
    tier: 3, inverted: true,
    roster: { count: 7, weights: { drone: 3, lancer: 2, dasher: 2, spinner: 1 } },
    features: { pylonClusters: 4, turrets: 4, depots: 5 } });
  const core = new Body({ name: 'Core', center: kettle.center, radius: 72, gravity: 1.4, color: hot.getHex(), detail: 10,
    tier: 3,
    roster: { count: 8, weights: { lancer: 3, spinner: 2, dasher: 2, minelayer: 1 } },
    features: { pylonClusters: 3, turrets: 6, depots: 4 } });
  kettle.interior = chamber;
  chamber.shell = kettle;
  chamber.interior = core;
  core.shell = chamber;

  const anchorDirs = spread(5, 0.7);
  populate(chamber, [], chamber.features);
  const anchors = anchorDirs.map((u, i) => {
    addFort(chamber, u, 3, 2, i * 1.7);
    return addAnchor(chamber, u, hot);
  });
  const ventDirs = spread(6, 2.1);
  populate(core, [], core.features);
  const vents = ventDirs.map((u, i) => {
    addFort(core, u, 3, 1, i * 2.3);
    return addVent(core, u, hot);
  });

  const small = 10 / core.radius;
  core.group.scale.setScalar(small);
  const shield = new THREE.Mesh(
    new THREE.IcosahedronGeometry(15, 1),
    new THREE.MeshBasicMaterial({ color: hot, wireframe: true, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false }),
  );
  chamber.group.add(shield);
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ color: hot, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
  glow.scale.setScalar(60);
  chamber.group.add(glow);
  bodies.push(chamber, core);
  return { chamber, core, anchors, vents, small, shield, glow };
}
