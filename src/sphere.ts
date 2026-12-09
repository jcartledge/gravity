import * as THREE from 'three';

// Motion on a sphere is tracked as a unit "up" vector u (from the body centre)
// and a unit tangent "forward" vector f. Altitude is kept separately.

const q = new THREE.Quaternion();
const a = new THREE.Vector3();
const m = new THREE.Matrix4();
const r = new THREE.Vector3();
const z = new THREE.Vector3();

export function orthonormalize(u: THREE.Vector3, f: THREE.Vector3) {
  u.normalize();
  f.addScaledVector(u, -f.dot(u)).normalize();
}

/** Travel `dist` along the great circle defined by (u, f) at orbit radius `radius`. */
export function moveAlong(u: THREE.Vector3, f: THREE.Vector3, dist: number, radius: number) {
  a.crossVectors(u, f).normalize();
  q.setFromAxisAngle(a, dist / radius);
  u.applyQuaternion(q);
  f.applyQuaternion(q);
  orthonormalize(u, f);
}

/** Yaw f around u. Positive = left. */
export function turn(u: THREE.Vector3, f: THREE.Vector3, angle: number) {
  q.setFromAxisAngle(u, angle);
  f.applyQuaternion(q);
  orthonormalize(u, f);
}

/** Tangent direction at u that points toward `dir` (projected). Falls back to any tangent. */
export function tangentToward(u: THREE.Vector3, dir: THREE.Vector3, out: THREE.Vector3) {
  out.copy(dir).addScaledVector(u, -dir.dot(u));
  if (out.lengthSq() < 1e-8) {
    out.set(1, 0, 0).addScaledVector(u, -u.x);
    if (out.lengthSq() < 1e-8) out.set(0, 0, 1).addScaledVector(u, -u.z);
  }
  return out.normalize();
}

/** Point an object so its local -Z is `fwd` and local +Y is `up`. */
export function orient(obj: THREE.Object3D, up: THREE.Vector3, fwd: THREE.Vector3) {
  r.crossVectors(fwd, up).normalize();
  z.copy(fwd).negate();
  const y = a.crossVectors(z, r);
  m.makeBasis(r, y, z);
  obj.quaternion.setFromRotationMatrix(m);
}

export function randomUnit(out: THREE.Vector3) {
  const u = Math.random() * 2 - 1;
  const t = Math.random() * Math.PI * 2;
  const s = Math.sqrt(1 - u * u);
  return out.set(s * Math.cos(t), u, s * Math.sin(t));
}

export function damp(k: number, dt: number) {
  return 1 - Math.exp(-k * dt);
}
