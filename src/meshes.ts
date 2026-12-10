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
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 1), new THREE.LineBasicMaterial({ color: c }));
  group.add(fill, edges);
  return group;
}

export function shipMesh() {
  const g = new THREE.BufferGeometry();
  // nose, left, right, top, bottom
  const v = [0, 0, -2.2, -1.6, 0, 0.9, 1.6, 0, 0.9, 0, 0.5, 0.5, 0, -0.25, 0.6];
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.setIndex([0, 1, 3, 0, 3, 2, 0, 2, 4, 0, 4, 1, 3, 1, 4, 3, 4, 2]);
  const ship = wire(g, 0x66ffff, 0.15);
  // Damage scars: jagged cracks across the upper wing faces, revealed as the hull wears down.
  // children[2] shows at 2 hull, children[3] adds more at 1.
  const P = (i: number) => new THREE.Vector3(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]);
  const on = (a: number, b: number, c: number, wa: number, wb: number) => {
    const wc = 1 - wa - wb;
    const p = P(a).multiplyScalar(wa).add(P(b).multiplyScalar(wb)).add(P(c).multiplyScalar(wc));
    return p.multiplyScalar(1.02); // just proud of the surface so it doesn't z-fight
  };
  const crack = (pts: THREE.Vector3[]) => pts.flatMap((p, i) => (i ? [pts[i - 1], p] : []));
  const scar = (lines: THREE.Vector3[]) => new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(lines),
    new THREE.LineBasicMaterial({ color: 0xffa040, transparent: true }),
  );
  // left wing (nose, left, top): a crack running in from the trailing edge
  const s1 = scar(crack([on(0, 1, 3, 0.08, 0.62), on(0, 1, 3, 0.2, 0.45), on(0, 1, 3, 0.28, 0.5), on(0, 1, 3, 0.42, 0.3), on(0, 1, 3, 0.5, 0.34)]));
  // right wing + a second branch on the left
  const s2 = scar([
    ...crack([on(0, 3, 2, 0.1, 0.25), on(0, 3, 2, 0.25, 0.3), on(0, 3, 2, 0.3, 0.15), on(0, 3, 2, 0.48, 0.18), on(0, 3, 2, 0.55, 0.08)]),
    ...crack([on(0, 1, 3, 0.2, 0.45), on(0, 1, 3, 0.18, 0.3), on(0, 1, 3, 0.3, 0.2)]),
  ]);
  s1.visible = s2.visible = false;
  ship.add(s1, s2);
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

export function bulletMesh() {
  return new THREE.Mesh(bulletGeo, bulletMat);
}
