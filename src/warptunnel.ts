import * as THREE from 'three';
import { Rail, newFrame } from './rail';

/**
 * Warp tunnel: a neon tube around the transfer rail in the destination's colour, carrying
 * on from the route beam on the planet. Built from ring hoops and lengthwise strands, with a
 * faint additive skin. A shader scrolls pulses of light along it toward the destination,
 * and fades the part right around the ship so it never blocks the view.
 */

const vert = /* glsl */ `
  attribute float aDist;
  attribute vec2 aRound;
  attribute vec3 aOut;
  varying float vDist;
  varying vec2 vRound;
  varying float vOutside;
  varying vec3 vWp;
  varying vec3 vN;
  void main() {
    vDist = aDist;
    vRound = aRound;
    // Seen from outside the tube here (the camera's on the outward side of the wall): 1.
    vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
    vN = mat3(modelMatrix) * aOut;
    vWp = wp;
    vOutside = dot(aOut, aOut) > 0.0 ? step(0.0, dot(cameraPosition - wp, vN)) : 0.0;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const frag = /* glsl */ `
  uniform vec3 uColor;
  uniform float uShip;
  uniform float uTime;
  uniform float uLen;
  uniform float uOpacity;
  uniform float uGap;
  uniform float uSpeed;
  uniform vec2 uFade;
  uniform vec2 uNear;
  uniform vec2 uFar;
  uniform vec2 uBoost;
  uniform float uReveal;
  uniform float uGain;
  uniform vec2 uTh;
  uniform vec3 uWin;
  uniform float uOneWay;
  uniform vec3 uLit;
  varying float vDist;
  varying vec2 vRound;
  varying float vOutside;
  varying vec3 vWp;
  varying vec3 vN;
  // 4x4 ordered dither: 0..1 thresholds, laid over the screen.
  float bayer(vec2 p) {
    ivec2 q = ivec2(mod(p, 4.0));
    int i = q.x + q.y * 4;
    int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
    return (float(m[i]) + 0.5) / 16.0;
  }
  void main() {
    float rel = vDist - uShip;
    // Seen from outside: another stretch of the tube, through the window (see below).
    float shut = uOneWay * vOutside * (1.0 - uReveal);
    // Hidden just around and behind the ship, full a little way ahead, thinning into the distance.
    // From outside, the shape of the tube shows wherever it's in view, out to the far distance.
    float near = mix(smoothstep(uNear.x, uNear.y, rel), 1.0, shut);
    float far = mix(1.0 - smoothstep(uFar.x, uFar.y, rel), 1.0 - smoothstep(600.0, 900.0, abs(rel)), shut);
    // Revealed (the pause map): the whole length shows, glow brighter, the dark wall gone.
    near = mix(near, 1.0, uReveal);
    // (The wall and skin go quickly, or the whole length of them piles up into a blur on the way out.)
    far = mix(far, 1.0, uReveal) * (uGain > 0.0 ? mix(1.0, uGain, uReveal) : 1.0 - smoothstep(0.0, 0.15, uReveal));
    // Pulses travelling toward the destination.
    float p = fract((vDist - uTime * uSpeed) / uGap);
    float pulse = 0.45 + 0.9 * pow(1.0 - p, 6.0);
    // Ends fade into the beam / the arrival.
    float ends = smoothstep(0.0, uFade.x, vDist) * (1.0 - smoothstep(uLen - uFade.y, uLen, vDist));
    // Bright close by, dimming with distance: the depth cue.
    float boost = 1.0 + uBoost.x * (1.0 - smoothstep(0.0, uBoost.y, max(rel, 0.0))) * (1.0 - uReveal);
    gl_FragColor = vec4(uColor * pulse * boost, min(1.0, uOpacity * near * far * ends * boost));
    // A window: away from the floor (round the tube from where the ship rides, uTh), the wall thins to
    // coverage uWin.z, so what's outside shows through, dimmed; the floor stays whole.
    float off = acos(clamp(dot(normalize(vRound), uTh), -1.0, 1.0));
    float cover = mix(1.0, uWin.z, smoothstep(uWin.x, uWin.x + uWin.y, off) * (1.0 - uReveal));
    // One way: out through the window, but not back in. Where you see the tube from outside (another
    // stretch of the coil, through the window) the wall is whole and solid, hiding what's in it.
    cover = mix(cover, 1.0, shut);
    #ifdef SHADE
    // The dark wall writes depth where it's solid, so wireframes outside the tube don't draw over it.
    // In the window it's dithered: a share of pixels solid, the rest open, so things outside show through
    // at that share of their brightness while anything inside the tube draws whole in front.
    gl_FragColor.a = mix(gl_FragColor.a, max(gl_FragColor.a, uOpacity * ends * far), shut);
    // ...and lit at its edges, so the outside reads as a solid tube with a shape, not a dark hole.
    float rim = 1.0 - abs(dot(normalize(vN), normalize(cameraPosition - vWp)));
    gl_FragColor.rgb = mix(gl_FragColor.rgb, uLit * 0.55, shut * pow(rim, 2.5) * far);
    if (gl_FragColor.a < 0.4 || bayer(gl_FragCoord.xy) >= cover) discard;
    #else
    gl_FragColor.a *= cover;
    #endif
  }
`;

export class WarpTunnel {
  readonly group = new THREE.Group();
  private mats: THREE.ShaderMaterial[] = [];

  /** `gap` and `speed`: spacing of the light pulses running down the tube, and how fast they go. */
  constructor(rail: Rail, color: THREE.ColorRepresentation, opts: { radius: number; neck: number; ramp: number; gap?: number; speed?: number; hoops?: number; fade?: [number, number];
    /** How much the tube's wall blocks the view out (0 clear .. 1 solid). */
    shade?: number;
    /** Sides round the tube, and where (distance ahead of the ship) the glow fades in: [hidden, full]. */
    sides?: number; near?: [number, number];
    /** The dark wall hides what's outside the tube (depth-writing) instead of only dimming it. */
    solid?: boolean;
    /** A window overhead: the wall thins to coverage `[2]` from `[0]` radians round from the floor, over
     *  `[1]` more (see setFloor). Default: none. */
    window?: [number, number, number];
    /** Brightness of the lines and the faint skin. */
    lines?: number; skin?: number;
    /** Distance ahead over which the glow fades out (depth). */
    far?: [number, number];
    /** Extra brightness right by the ship, falling off over `nearBoost[1]` units ahead: [gain, distance]. */
    nearBoost?: [number, number]; }) {
    const len = rail.length;
    const fr = newFrame();
    const right = new THREE.Vector3();
    const SIDES = opts.sides ?? 12;
    const STEP = 4; // distance between cross-sections
    const n = Math.max(2, Math.ceil(len / STEP));
    const rows: THREE.Vector3[][] = [];
    const dists: number[] = [];
    const centres: THREE.Vector3[] = [];
    for (let i = 0; i <= n; i++) {
      const d = (i / n) * len;
      rail.frameAt(d, fr);
      right.crossVectors(fr.tan, fr.up).normalize();
      // Narrow neck at the launch point (matching the planet's beam), flaring to full width,
      // and closing again on approach.
      const open = Math.min(THREE.MathUtils.smoothstep(d, 0, opts.ramp), 1 - THREE.MathUtils.smoothstep(d, len - opts.ramp, len));
      const r = THREE.MathUtils.lerp(opts.neck, opts.radius, open);
      const row: THREE.Vector3[] = [];
      for (let s = 0; s < SIDES; s++) {
        const a = (s / SIDES) * Math.PI * 2;
        row.push(fr.pos.clone().addScaledVector(right, Math.cos(a) * r).addScaledVector(fr.up, Math.sin(a) * r));
      }
      rows.push(row);
      dists.push(d);
      centres.push(fr.pos.clone());
    }

    const make = (opacity: number, shade = false, boost = false) => {
      const m = new THREE.ShaderMaterial({
        vertexShader: vert,
        fragmentShader: frag,
        uniforms: {
          uColor: { value: new THREE.Color(color).multiplyScalar(shade ? 0.05 : 1) },
          uShip: { value: 0 },
          uTime: { value: 0 },
          uLen: { value: len },
          uOpacity: { value: opacity },
          uGap: { value: opts.gap ?? 90 },
          uSpeed: { value: opts.speed ?? 160 },
          uFade: { value: new THREE.Vector2(...(opts.fade ?? [25, 60])) },
          // The dark wall carries on right round the ship (it can't hide anything bright); the glow clears.
          uBoost: { value: new THREE.Vector2(...(boost ? opts.nearBoost ?? [0, 1] : [0, 1])) },
          uFar: { value: new THREE.Vector2(...(shade ? [600, 900] : opts.far ?? [260, 520])) },
          uReveal: { value: 0 },
          uGain: { value: 0 },
          uTh: { value: new THREE.Vector2(1, 0) },
          // Only the dark wall opens up; the glow lines and skin stay whole.
          uWin: { value: new THREE.Vector3(...(shade && opts.window ? opts.window : [0, 1, 1])) },
          uOneWay: { value: opts.window ? 1 : 0 },
          uLit: { value: new THREE.Color(color) },
          uNear: { value: shade ? new THREE.Vector2(-30, -8) : new THREE.Vector2(...(opts.near ?? [-6, 14])) },
        },
        transparent: true,
        blending: shade ? THREE.NormalBlending : THREE.AdditiveBlending,
        defines: shade && opts.solid ? { SHADE: '' } : {},
        depthWrite: !!(shade && opts.solid),
        // Pushed back a touch so the glow lines on the same surface still draw.
        polygonOffset: !!(shade && opts.solid), polygonOffsetFactor: 2, polygonOffsetUnits: 4,
        side: THREE.DoubleSide,
      });
      this.mats.push(m);
      return m;
    };

    // Lines: hoops every few sections plus lengthwise strands.
    const lp: number[] = [];
    const ld: number[] = [];
    const lo: number[] = [];
    const seg = (i: number, s: number, j: number, t: number) => {
      const a = rows[i][s], b = rows[j][t], ca = centres[i], cb = centres[j];
      lp.push(a.x, a.y, a.z, b.x, b.y, b.z);
      ld.push(dists[i], dists[j]);
      lo.push(a.x - ca.x, a.y - ca.y, a.z - ca.z, b.x - cb.x, b.y - cb.y, b.z - cb.z);
    };
    for (let i = 0; i <= n; i++) {
      if (i % (opts.hoops ?? 4) === 0) for (let s = 0; s < SIDES; s++) seg(i, s, i, (s + 1) % SIDES);
      if (i < n) for (let s = 0; s < SIDES; s += 2) seg(i, s, i + 1, s);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    lg.setAttribute('aDist', new THREE.Float32BufferAttribute(ld, 1));
    lg.setAttribute('aOut', new THREE.Float32BufferAttribute(lo, 3));
    lg.setAttribute('aRound', new THREE.Float32BufferAttribute(new Float32Array(ld.length * 2).map((_, i) => (i % 2 ? 0 : 1)), 2));
    const lines = new THREE.LineSegments(lg, make(opts.lines ?? 0.9, false, true));
    // Revealed on the pause map, only the lines show (the skin and wall would pile up into a blur).
    (lines.material as THREE.ShaderMaterial).uniforms.uGain.value = 0.5;
    lines.frustumCulled = false;

    // Skin: a faint triangle tube.
    const sp: number[] = [];
    const so: number[] = [];
    const sr: number[] = [];
    const sd: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= n; i++) {
      for (let s = 0; s < SIDES; s++) {
        const p = rows[i][s];
        sp.push(p.x, p.y, p.z);
        sd.push(dists[i]);
        const a = (s / SIDES) * Math.PI * 2;
        sr.push(Math.cos(a), Math.sin(a));
        so.push(p.x - centres[i].x, p.y - centres[i].y, p.z - centres[i].z);
      }
    }
    for (let i = 0; i < n; i++) {
      for (let s = 0; s < SIDES; s++) {
        const a = i * SIDES + s;
        const b = i * SIDES + ((s + 1) % SIDES);
        const c = a + SIDES;
        const d = b + SIDES;
        idx.push(a, c, b, b, c, d);
      }
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    sg.setAttribute('aDist', new THREE.Float32BufferAttribute(sd, 1));
    sg.setAttribute('aRound', new THREE.Float32BufferAttribute(sr, 2));
    sg.setAttribute('aOut', new THREE.Float32BufferAttribute(so, 3));
    sg.setIndex(idx);
    const skin = new THREE.Mesh(sg, make(opts.skin ?? 0.07));
    skin.frustumCulled = false;
    // Shade: a dark wall behind the glow, so the inside of the tube reads as a tube and the starfield
    // and worlds outside are only half seen through it. Drawn first, under the glow.
    const shade = new THREE.Mesh(sg, make(opts.shade ?? 0.8, true));
    shade.frustumCulled = false;
    shade.renderOrder = -1;

    this.group.add(shade, skin, lines);
  }

  /** Show the whole tube, brighter (0 as flown .. 1 all of it), for the pause map. */
  reveal(k: number) {
    for (const m of this.mats) m.uniforms.uReveal.value = k;
    // The solid wall stops writing depth while revealed (from far off it would blot out the map).
    const shade = (this.group.children[0] as THREE.Mesh).material as THREE.ShaderMaterial;
    const solid = 'SHADE' in shade.defines && k < 0.01;
    shade.depthWrite = shade.polygonOffset = solid;
  }

  /** Where round the tube the floor is (angle th, as wallDir), for the window. */
  setFloor(th: number) {
    for (const m of this.mats) m.uniforms.uTh.value.set(Math.cos(th), Math.sin(th));
  }

  update(shipDist: number, time: number) {
    for (const m of this.mats) {
      m.uniforms.uShip.value = shipDist;
      m.uniforms.uTime.value = time;
    }
  }

  dispose() {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose();
    });
    for (const m of this.mats) m.dispose();
  }
}
