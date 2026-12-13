import * as THREE from 'three';

/**
 * Explosion set-pieces built from a few additive primitives: a glow flash (sprite), an expanding
 * wire shell, flat shockwave rings that hug the ground, a light pillar, and tumbling debris.
 * Each effect can start after a delay so big explosions can be staged.
 */

type Kind = 'flash' | 'shell' | 'ring' | 'pillar' | 'shard';

interface Fx {
  kind: Kind;
  obj: THREE.Object3D;
  mat: THREE.Material & { opacity: number; color: THREE.Color };
  delay: number;
  age: number;
  dur: number;
  size: number;
  vel?: THREE.Vector3;
  spin?: THREE.Vector3;
}

const Y = new THREE.Vector3(0, 1, 0);
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.75)');
  grad.addColorStop(0.45, 'rgba(255,255,255,0.18)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

export class Blasts {
  private list: Fx[] = [];
  private glow = glowTexture();
  private shellGeo = new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1, 1));
  private ringGeo = new THREE.RingGeometry(0.86, 1, 64);
  private pillarGeo = new THREE.CylinderGeometry(1, 1, 1, 24, 1, true).translate(0, 0.5, 0);
  private shardGeo = new THREE.EdgesGeometry(new THREE.TetrahedronGeometry(1, 0));

  /** Camera position, set each frame: glows fade as the camera gets inside them so fly-throughs don't white out. */
  readonly eye = new THREE.Vector3();

  /**
   * Finished effects wait here to be reused, by kind. Making and disposing a material per blast means
   * that whenever the last one of a kind goes, three.js frees its shader, and the next blast stalls to
   * recompile it: a hitch on every explosion after a quiet spell. Reuse keeps them all alive.
   */
  private pool = new Map<Kind, { obj: THREE.Object3D; mat: Fx['mat'] }[]>();

  constructor(private scene: THREE.Scene) {
    // One of each up front (black, so invisible), so their shaders are built while the game loads.
    const o = new THREE.Vector3();
    this.flash(o, 0x000000, 0.01, 0.05);
    this.shell(o, 0x000000, 0.01, 0.05);
    this.ring(o, Y, 0x000000, 0.01, 0.05);
    this.pillar(o, Y, 0x000000, 0.01, 0.01, 0.05);
    this.debris(o, Y, 0x000000, 1, 0);
  }

  /** A pooled object of `kind`, or a new one from `make`; recoloured, full opacity, transforms reset. */
  private take<O extends THREE.Object3D, M extends Fx['mat']>(kind: Kind, color: THREE.ColorRepresentation, make: () => { obj: O; mat: M }) {
    const got = (this.pool.get(kind)?.pop() as { obj: O; mat: M } | undefined) ?? make();
    got.mat.color.set(color);
    got.mat.opacity = 1;
    got.obj.position.set(0, 0, 0);
    got.obj.rotation.set(0, 0, 0);
    got.obj.scale.setScalar(1);
    return got;
  }

  private nearFade(f: Fx) {
    const p = f.obj.position;
    if (f.kind === 'pillar') {
      // distance from the eye to the pillar's axis
      const axis = tmpA.set(0, 1, 0).applyQuaternion(f.obj.quaternion);
      const v = tmpB.copy(this.eye).sub(p);
      const d = v.addScaledVector(axis, -v.dot(axis)).length();
      return 0.12 + 0.88 * THREE.MathUtils.smoothstep(d, 2, 22);
    }
    const d = p.distanceTo(this.eye);
    return 0.1 + 0.9 * THREE.MathUtils.smoothstep(d, 3, f.size * 0.9);
  }

  private add(kind: Kind, obj: THREE.Object3D, mat: Fx['mat'], dur: number, size: number, delay: number, extra: Partial<Fx> = {}) {
    obj.visible = delay <= 0;
    this.scene.add(obj);
    this.list.push({ kind, obj, mat, delay, age: 0, dur, size, ...extra });
  }

  private additive<T extends THREE.Material>(m: T) {
    m.transparent = true;
    m.blending = THREE.AdditiveBlending;
    m.depthWrite = false;
    return m;
  }

  /** Bright glow that pops and fades — what makes the bloom bite. */
  flash(at: THREE.Vector3, color: THREE.ColorRepresentation, size: number, dur = 0.35, delay = 0) {
    const { obj: s, mat } = this.take('flash', color, () => {
      const mat = this.additive(new THREE.SpriteMaterial({ map: this.glow }));
      return { obj: new THREE.Sprite(mat), mat };
    });
    s.position.copy(at);
    this.add('flash', s, mat, dur, size, delay);
  }

  /** Expanding wire sphere. */
  shell(at: THREE.Vector3, color: THREE.ColorRepresentation, radius: number, dur = 0.45, delay = 0) {
    const { obj: m, mat } = this.take('shell', color, () => {
      const mat = this.additive(new THREE.LineBasicMaterial());
      return { obj: new THREE.LineSegments(this.shellGeo, mat), mat };
    });
    m.position.copy(at);
    m.rotation.set(Math.random() * 6, Math.random() * 6, 0);
    this.add('shell', m, mat, dur, radius, delay);
  }

  /** Flat shockwave lying on the surface (normal = local up). */
  ring(at: THREE.Vector3, normal: THREE.Vector3, color: THREE.ColorRepresentation, radius: number, dur = 0.6, delay = 0) {
    const { obj: m, mat } = this.take('ring', color, () => {
      const mat = this.additive(new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      return { obj: new THREE.Mesh(this.ringGeo, mat), mat };
    });
    m.position.copy(at);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    this.add('ring', m, mat, dur, radius, delay);
  }

  /** Column of light shooting up from the ground. */
  pillar(at: THREE.Vector3, normal: THREE.Vector3, color: THREE.ColorRepresentation, height: number, width: number, dur = 1.2, delay = 0) {
    const { obj: m, mat } = this.take('pillar', color, () => {
      const mat = this.additive(new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
      return { obj: new THREE.Mesh(this.pillarGeo, mat), mat };
    });
    m.position.copy(at);
    m.quaternion.setFromUnitVectors(Y, normal);
    m.userData.height = height;
    this.add('pillar', m, mat, dur, width, delay);
  }

  /** Tumbling wire fragments thrown up and out, pulled back down along -normal. */
  debris(at: THREE.Vector3, normal: THREE.Vector3, color: THREE.ColorRepresentation, count: number, speed: number, size = 0.6) {
    for (let i = 0; i < count; i++) {
      const { obj: m, mat } = this.take('shard', color, () => {
        const mat = this.additive(new THREE.LineBasicMaterial());
        return { obj: new THREE.LineSegments(this.shardGeo, mat), mat };
      });
      m.position.copy(at);
      const s = size * (0.5 + Math.random());
      m.scale.setScalar(s);
      const v = new THREE.Vector3(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize();
      v.addScaledVector(normal, 1.2).normalize().multiplyScalar(speed * (0.5 + Math.random() * 0.7));
      const spin = new THREE.Vector3(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).multiplyScalar(10);
      this.add('shard', m, mat, 1.4 + Math.random() * 0.8, s, 0, { vel: v, spin, obj: m });
      m.userData.normal = normal.clone();
    }
  }

  clear() {
    for (const f of this.list) this.retire(f);
    this.list = [];
  }

  private retire(f: Fx) {
    this.scene.remove(f.obj);
    let p = this.pool.get(f.kind);
    if (!p) this.pool.set(f.kind, (p = []));
    p.push({ obj: f.obj, mat: f.mat });
  }

  update(dt: number) {
    for (let i = this.list.length - 1; i >= 0; i--) {
      const f = this.list[i];
      if (f.delay > 0) {
        f.delay -= dt;
        if (f.delay > 0) continue;
        f.obj.visible = true;
      }
      f.age += dt;
      const k = Math.min(1, f.age / f.dur);
      const ease = 1 - (1 - k) ** 3; // fast out, slow settle
      switch (f.kind) {
        case 'flash':
          f.obj.scale.setScalar(f.size * (0.4 + 0.6 * ease));
          f.mat.opacity = (1 - k) ** 2 * this.nearFade(f);
          break;
        case 'shell':
          f.obj.scale.setScalar(0.3 + f.size * ease);
          f.obj.rotation.y += dt * 1.5;
          f.mat.opacity = 1 - k;
          break;
        case 'ring':
          f.obj.scale.setScalar(0.5 + f.size * ease);
          f.mat.opacity = (1 - k) * 0.9;
          break;
        case 'pillar': {
          const h = f.obj.userData.height as number;
          const w = f.size * (1 - 0.7 * k);
          f.obj.scale.set(w, h * Math.min(1, k * 6), w);
          f.mat.opacity = (1 - k) ** 1.5 * 0.85 * this.nearFade(f);
          break;
        }
        case 'shard':
          f.vel!.addScaledVector(f.obj.userData.normal as THREE.Vector3, -30 * dt);
          f.obj.position.addScaledVector(f.vel!, dt);
          f.obj.rotation.x += f.spin!.x * dt;
          f.obj.rotation.y += f.spin!.y * dt;
          f.obj.rotation.z += f.spin!.z * dt;
          f.mat.opacity = 1 - k * k;
          break;
      }
      if (k >= 1) {
        this.retire(f);
        this.list.splice(i, 1);
      }
    }
  }
}
