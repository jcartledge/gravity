import * as THREE from 'three';

/** Glowing edge lines over a near-black fill — the core visual language. */
export function wire(geo: THREE.BufferGeometry, color: THREE.ColorRepresentation, fillAmount = 0.04) {
  const c = new THREE.Color(color);
  const group = new THREE.Group();
  const fill = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({
      color: c.clone().multiplyScalar(fillAmount),
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    }),
  );
  const edges = new THREE.LineSegments(edgeCache.get(geo) ?? new THREE.EdgesGeometry(geo, 1), new THREE.LineBasicMaterial({ color: c }));
  group.add(fill, edges);
  return group;
}

const edgeCache = new WeakMap<THREE.BufferGeometry, THREE.BufferGeometry>();
const geoCache = new Map<string, THREE.BufferGeometry>();

/**
 * A shared shape for things spawned over and over (enemies, pickups): built and edge-traced once per
 * key (edges drawn where faces meet at more than `edgeAngle` degrees), then reused, so a spawn costs no geometry work and nothing piles up on the GPU.
 */
export function sharedGeo(key: string, make: () => THREE.BufferGeometry, edgeAngle = 1) {
  let g = geoCache.get(key);
  if (!g) {
    g = make();
    edgeCache.set(g, new THREE.EdgesGeometry(g, edgeAngle));
    geoCache.set(key, g);
  }
  return g;
}

/** Free a wire() group's materials (its geometry may be shared, so it's kept). */
export function disposeWire(group: THREE.Object3D) {
  group.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | undefined;
    if (m) m.dispose();
  });
}

export function shipMesh() {
  const g = new THREE.BufferGeometry();
  // nose, left, right, top, bottom
  const v = [0, 0, -2.2, -1.6, 0, 0.9, 1.6, 0, 0.9, 0, 0.5, 0.5, 0, -0.25, 0.6];
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.setIndex([0, 1, 3, 0, 3, 2, 0, 2, 4, 0, 4, 1, 3, 1, 4, 3, 4, 2]);
  const ship = wire(g, 0x66ffff, 0.15);
  // Transparent so the ship can fade as its hull wears down (see Game.updateShipVisual).
  for (const ch of ship.children) {
    const m = (ch as THREE.Mesh).material as THREE.Material;
    m.transparent = true;
  }
  return ship;
}

export function enemyMesh() {
  return wire(new THREE.OctahedronGeometry(1.1), 0xff3cc8, 0.12);
}

export function rockMesh(radius: number) {
  return wire(new THREE.IcosahedronGeometry(radius, 0), 0xff6a3c, 0.1);
}

export function ringMesh(radius: number) {
  const pts: THREE.Vector3[] = [];
  const n = 40;
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(t) * radius, Math.sin(t) * radius, 0));
  }
  const group = new THREE.Group();
  const mat = new THREE.LineBasicMaterial({ color: 0xffff66 });
  group.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), mat));
  // tick marks
  const ticks: THREE.Vector3[] = [];
  for (let i = 0; i < 4; i++) {
    const t = (i / 4) * Math.PI * 2 + Math.PI / 4;
    ticks.push(
      new THREE.Vector3(Math.cos(t) * radius, Math.sin(t) * radius, 0),
      new THREE.Vector3(Math.cos(t) * radius * 1.3, Math.sin(t) * radius * 1.3, 0),
    );
  }
  group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(ticks), mat));
  return group;
}

const bulletGeo = new THREE.BoxGeometry(0.14, 0.14, 1.8);
const bulletMat = new THREE.MeshBasicMaterial({ color: 0xfff6a0 });
const missileGeo = new THREE.OctahedronGeometry(0.32, 0).scale(1, 1, 2.4);
const missileMat = new THREE.MeshBasicMaterial({ color: 0x8cc8ff });
export function missileMesh() {
  return new THREE.Mesh(missileGeo, missileMat);
}

const bulletMats = new Map<number, THREE.MeshBasicMaterial>();
/** A shot; `color` tints it (blast and pierce shots), sharing one material per colour. */
export function bulletMesh(color?: number) {
  if (color === undefined) return new THREE.Mesh(bulletGeo, bulletMat);
  let m = bulletMats.get(color);
  if (!m) bulletMats.set(color, (m = new THREE.MeshBasicMaterial({ color })));
  return new THREE.Mesh(bulletGeo, m);
}
