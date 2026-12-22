import * as THREE from 'three';
import type { Body } from './body';
import { CFG } from './config';
import { windowAxis } from './structures';
import { PICKUP_INFO, type PickupKind } from './powerups';

const PICKUP_COL = Object.fromEntries(
  Object.entries(PICKUP_INFO).map(([k, v]) => [k, new THREE.Color(v.color)]),
) as Record<PickupKind, THREE.Color>;

// Isometric radar: a small orthographic view of the current body as a wire globe, rotated so
// you're at the centre of its disc with your heading pointing up-screen. Everything stands on a stalk from
// the surface to its altitude (exaggerated), Elite-style, and things on the far side are dimmed.

export interface RadarBlip {
  u: THREE.Vector3;
  alt: number;
}

/** Radar square in px: 210 on desktop, a third of the short side on phones (matches the CSS in index.html). */
const radarSize = (w: number, h: number) => Math.min(210, Math.round(0.34 * Math.min(w, h)));
const ALT_SCALE = 3; // altitude exaggeration, in body radii per body radius
const VIEW = new THREE.Vector3(0, 1, 1.25).normalize(); // direction toward the camera, radar space
// Radar-space basis matching the screen: right, up, toward camera.
const SCREEN_UP = new THREE.Vector3(0, 1, 0).addScaledVector(VIEW, -VIEW.y).normalize();
const SCREEN = new THREE.Matrix4().makeBasis(
  new THREE.Vector3().crossVectors(SCREEN_UP, VIEW), SCREEN_UP, VIEW);

const COL = {
  player: new THREE.Color(0x66ffff),
  enemy: new THREE.Color(0xff3cc8),
  turret: new THREE.Color(0xff5a3c),
  depot: new THREE.Color(0xffe066),
  pylon: new THREE.Color(0x3a6a6a),
};

/** A growable point cloud with per-vertex colours and matching surface stalks. */
class Blips {
  readonly points: THREE.Points;
  readonly stalks: THREE.LineSegments;
  private pos: Float32Array;
  private col: Float32Array;
  private sPos: Float32Array;
  private sCol: Float32Array;
  private n = 0;

  constructor(private max: number, size: number, stalkOpacity = 0.55) {
    this.pos = new Float32Array(max * 3);
    this.col = new Float32Array(max * 3);
    this.sPos = new Float32Array(max * 6);
    this.sCol = new Float32Array(max * 6);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    this.points = new THREE.Points(g, new THREE.PointsMaterial({ size, sizeAttenuation: false, vertexColors: true }));
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(this.sPos, 3));
    sg.setAttribute('color', new THREE.BufferAttribute(this.sCol, 3));
    this.stalks = new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: stalkOpacity }));
    this.points.frustumCulled = this.stalks.frustumCulled = false;
  }

  begin() { this.n = 0; }

  add(u: THREE.Vector3, h: number, c: THREE.Color, dim: number, stalk = true) {
    if (this.n >= this.max) return;
    const i = this.n++;
    const r = 1 + h;
    this.pos.set([u.x * r, u.y * r, u.z * r], i * 3);
    this.col.set([c.r * dim, c.g * dim, c.b * dim], i * 3);
    if (stalk) {
      this.sPos.set([u.x, u.y, u.z, u.x * r, u.y * r, u.z * r], i * 6);
      this.sCol.set([c.r * dim * 0.5, c.g * dim * 0.5, c.b * dim * 0.5, c.r * dim, c.g * dim, c.b * dim], i * 6);
    } else {
      this.sPos.fill(0, i * 6, i * 6 + 6);
    }
  }

  end() {
    for (const o of [this.points, this.stalks]) {
      for (const a of Object.values(o.geometry.attributes)) (a as THREE.BufferAttribute).needsUpdate = true;
    }
    this.points.geometry.setDrawRange(0, this.n);
    this.stalks.geometry.setDrawRange(0, this.n * 2);
  }
}

/** The Core's boss. */
const LATTICE = new THREE.Color(0xf0e6ff);

export class Radar {
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1.5, 1.5, 1.5, -1.5, 0.1, 20);
  private globe = new THREE.Group();
  private shell = new THREE.Group();
  private windows = new THREE.Group();
  private big = new Blips(16, 8, 0.9); // keys
  private small = new Blips(256, 3.5); // turrets, depots
  private tiny = new Blips(256, 2, 0); // pylons
  private units = new Blips(64, 4.5); // enemies
  private me = new Blips(1, 7, 1);
  private body: Body | null = null;
  private q = new THREE.Quaternion();
  private qTarget = new THREE.Quaternion();
  private m = new THREE.Matrix4();
  private m2 = new THREE.Matrix4();
  private v = new THREE.Vector3();
  private w = new THREE.Vector3();
  visible = true;

  constructor() {
    this.camera.position.copy(VIEW).multiplyScalar(8);
    this.camera.lookAt(0, 0, 0);
    this.globe.add(this.shell, this.windows);
    for (const b of [this.tiny, this.small, this.units, this.big, this.me]) this.globe.add(b.stalks, b.points);
    this.scene.add(this.globe);
    const backdrop = new THREE.Mesh(new THREE.CircleGeometry(1.5, 48),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.55, depthWrite: false }));
    backdrop.position.copy(VIEW).multiplyScalar(-3);
    backdrop.lookAt(this.camera.position);
    backdrop.renderOrder = -1;
    this.scene.add(backdrop);
    // equator-style ground ellipse under the globe, fixed in radar space
    const ring: THREE.Vector3[] = [];
    for (let i = 0; i < 64; i++) {
      const t = (i / 64) * Math.PI * 2;
      ring.push(new THREE.Vector3(Math.cos(t) * 1.3, -1.0, Math.sin(t) * 1.3));
    }
    this.scene.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(ring),
      new THREE.LineBasicMaterial({ color: 0x1a4a4a })));
  }

  /** Rebuild the globe and launch windows for a body (call on arrival and when a route opens). */
  setBody(body: Body) {
    this.body = body;
    this.shell.clear();
    this.windows.clear();
    const geo = new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1, 2));
    this.shell.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
      color: body.color.clone().multiplyScalar(0.45), transparent: true, opacity: 0.6,
    })));
    const ang = THREE.MathUtils.degToRad(CFG.transfer.windowAngleDeg);
    for (const link of body.links) {
      const axis = windowAxis(body, link.to);
      const e1 = new THREE.Vector3(1, 0, 0).cross(axis);
      if (e1.lengthSq() < 1e-6) e1.set(0, 0, 1).cross(axis);
      e1.normalize();
      const e2 = new THREE.Vector3().crossVectors(axis, e1);
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i < 40; i++) {
        const t = (i / 40) * Math.PI * 2;
        pts.push(axis.clone().multiplyScalar(Math.cos(ang))
          .addScaledVector(e1, Math.sin(ang) * Math.cos(t)).addScaledVector(e2, Math.sin(ang) * Math.sin(t))
          .multiplyScalar(1.01));
      }
      const mat = new THREE.LineBasicMaterial({ color: link.to.color, transparent: true, opacity: link.open ? 0.95 : 0.25 });
      this.windows.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), mat));
      if (link.open) {
        this.windows.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([axis.clone(), axis.clone().multiplyScalar(1.45)]), mat));
      }
    }
  }

  /** Far-side dimming: brightness from how much a radar-space point faces the camera. */
  private dim(u: THREE.Vector3) {
    // Seen from inside a hollow, the near side is the far face of the globe.
    const d = this.v.copy(u).applyQuaternion(this.q).dot(VIEW) * (this.body?.sign ?? 1);
    return d > -0.15 ? 1 : 0.28;
  }

  update(dt: number, player: { u: THREE.Vector3; f: THREE.Vector3; alt: number } | null, enemies: RadarBlip[], items: (RadarBlip & { kind: PickupKind })[] = [], boss: THREE.Vector3 | null = null) {
    const body = this.body;
    if (!body) return;
    // Altitude stalks point up: inward on a hollow.
    const altK = (ALT_SCALE / body.radius) * body.sign;

    if (player) {
      // Rotate so the player's surface point faces the camera (centre of the globe's disc)
      // and their heading points up-screen.
      // In a hollow, look from the centre out through the globe to your spot on the far face, so left
      // and right match the view.
      const up = this.v.copy(player.u).multiplyScalar(body.sign);
      const right = this.w.crossVectors(player.f, up).normalize();
      this.m.makeBasis(right, player.f, up).invert();
      this.qTarget.setFromRotationMatrix(this.m2.multiplyMatrices(SCREEN, this.m));
      this.q.slerp(this.qTarget, 1 - Math.exp(-12 * dt));
    } else {
      // In transit: idle spin.
      this.q.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), dt * 0.4));
    }
    this.globe.quaternion.copy(this.q);

    this.big.begin(); this.small.begin(); this.tiny.begin(); this.units.begin(); this.me.begin();
    for (const s of body.structures) {
      if (!s.alive) continue;
      const d = this.dim(s.u);
      if (s.kind === 'key' || s.kind === 'master') this.big.add(s.u, 0.32, s.base, d);
      else if (s.kind === 'turret' || s.kind === 'flak') this.small.add(s.u, 0.02, COL.turret, d, false);
      else if (s.kind === 'depot') this.small.add(s.u, 0.02, COL.depot, d, false);
      else if (s.kind === 'cache') this.small.add(s.u, 0.02, s.base, d, false);
      else if (s.kind === 'beacon') this.small.add(s.u, 0.03, s.base, d, false);
      else if (s.kind === 'anchor') this.big.add(s.u, 0.32, s.base, d);
      else this.tiny.add(s.u, 0.01, COL.pylon, d, false);
    }
    if (boss) this.big.add(boss, 0.5, LATTICE, this.dim(boss));
    for (const e of enemies) this.units.add(e.u, e.alt * altK, COL.enemy, this.dim(e.u));
    for (const p of items) this.units.add(p.u, p.alt * altK, PICKUP_COL[p.kind], this.dim(p.u));
    if (player) this.me.add(player.u, player.alt * altK, COL.player, 1);
    this.big.end(); this.small.end(); this.tiny.end(); this.units.end(); this.me.end();
  }

  render(renderer: THREE.WebGLRenderer) {
    if (!this.visible || !this.body) return;
    const w = renderer.domElement.clientWidth;
    const pad = 14;
    const SIZE = radarSize(w, renderer.domElement.clientHeight);
    const x = w - SIZE - pad;
    const y = pad;
    renderer.autoClear = false;
    renderer.setScissorTest(true);
    renderer.setScissor(x, y, SIZE, SIZE);
    renderer.setViewport(x, y, SIZE, SIZE);
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, w, renderer.domElement.clientHeight);
    renderer.autoClear = true;
  }
}
