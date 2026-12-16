import * as THREE from 'three';

// A stroke font for announcements drawn as wireframe in the scene: each glyph is line segments on a
// 4 × 6 grid (x right, y up), in the spirit of the old vector arcade machines.
type Seg = [number, number, number, number];
const box: Seg[] = [[0, 0, 0, 6], [0, 6, 4, 6], [4, 6, 4, 0], [4, 0, 0, 0]];
const path = (...p: number[]): Seg[] => {
  const out: Seg[] = [];
  for (let i = 0; i + 3 < p.length; i += 2) out.push([p[i], p[i + 1], p[i + 2], p[i + 3]]);
  return out;
};
const S = path(4, 6, 0, 6, 0, 3, 4, 3, 4, 0, 0, 0);
const GLYPHS: Record<string, Seg[]> = {
  A: [...path(0, 0, 0, 4, 2, 6, 4, 4, 4, 0), [0, 3, 4, 3]],
  B: [...path(0, 0, 0, 6, 3, 6, 4, 5, 4, 4, 3, 3, 4, 2, 4, 1, 3, 0, 0, 0), [0, 3, 3, 3]],
  C: path(4, 6, 0, 6, 0, 0, 4, 0),
  D: path(0, 0, 0, 6, 2, 6, 4, 4, 4, 2, 2, 0, 0, 0),
  E: [...path(4, 6, 0, 6, 0, 0, 4, 0), [0, 3, 3, 3]],
  F: [...path(4, 6, 0, 6, 0, 0), [0, 3, 3, 3]],
  G: path(4, 6, 0, 6, 0, 0, 4, 0, 4, 2, 2, 2),
  H: [[0, 0, 0, 6], [4, 0, 4, 6], [0, 3, 4, 3]],
  I: [[0, 6, 4, 6], [2, 6, 2, 0], [0, 0, 4, 0]],
  J: path(4, 6, 4, 0, 2, 0, 0, 2),
  K: [[0, 0, 0, 6], ...path(4, 6, 0, 3, 4, 0)],
  L: path(0, 6, 0, 0, 4, 0),
  M: path(0, 0, 0, 6, 2, 4, 4, 6, 4, 0),
  N: path(0, 0, 0, 6, 4, 0, 4, 6),
  O: box,
  P: path(0, 0, 0, 6, 4, 6, 4, 3, 0, 3),
  Q: [...box, [2, 2, 4, 0]],
  R: [...path(0, 0, 0, 6, 4, 6, 4, 3, 0, 3), [1, 3, 4, 0]],
  S,
  T: [[0, 6, 4, 6], [2, 6, 2, 0]],
  U: path(0, 6, 0, 0, 4, 0, 4, 6),
  V: path(0, 6, 2, 0, 4, 6),
  W: path(0, 6, 0, 0, 2, 2, 4, 0, 4, 6),
  X: [[0, 0, 4, 6], [0, 6, 4, 0]],
  Y: [[0, 6, 2, 3], [4, 6, 2, 3], [2, 3, 2, 0]],
  Z: path(0, 6, 4, 6, 0, 0, 4, 0),
  0: [...box, [0, 0, 4, 6]],
  1: [[2, 0, 2, 6], [2, 6, 1, 5]],
  2: path(0, 6, 4, 6, 4, 3, 0, 3, 0, 0, 4, 0),
  3: [...path(0, 6, 4, 6, 4, 0, 0, 0), [1, 3, 4, 3]],
  4: [...path(0, 6, 0, 3, 4, 3), [4, 6, 4, 0]],
  5: S,
  6: path(4, 6, 0, 6, 0, 0, 4, 0, 4, 3, 0, 3),
  7: path(0, 6, 4, 6, 1, 0),
  8: [...box, [0, 3, 4, 3]],
  9: path(4, 3, 0, 3, 0, 6, 4, 6, 4, 0, 0, 0),
  '+': [[2, 1, 2, 5], [0, 3, 4, 3]],
  '-': [[0, 3, 4, 3]],
  '/': [[0, 0, 4, 6]],
  '.': [[2, 0, 2, 0.6]],
  ' ': [],
};

/** Advance per character, in grid units (glyph 4 wide plus a gap). */
const ADVANCE = 6;

/** Line geometry for `text`, centred on the origin, `size` world units tall. */
export function textGeometry(text: string, size: number) {
  const k = size / 6;
  const chars = [...text.toUpperCase()];
  const width = (chars.length * ADVANCE - 2) * k;
  const pts: number[] = [];
  chars.forEach((ch, i) => {
    const x0 = i * ADVANCE * k - width / 2;
    for (const [ax, ay, bx, by] of GLYPHS[ch] ?? []) pts.push(x0 + ax * k, ay * k - size / 2, 0, x0 + bx * k, by * k - size / 2, 0);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return { geometry: g, width };
}

/** A wireframe text object: lines in `color`, drawn over the scene (no depth test). */
export function textMesh(text: string, size: number, color: THREE.ColorRepresentation) {
  const { geometry, width } = textGeometry(text, size);
  const mat = new THREE.LineBasicMaterial({ color, transparent: true, depthTest: false, depthWrite: false });
  const mesh = new THREE.LineSegments(geometry, mat);
  mesh.renderOrder = 10;
  mesh.frustumCulled = false;
  return { mesh, width };
}
