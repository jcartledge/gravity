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
  attribute float aMix;
  attribute float aGain;
  varying float vDist;
  varying float vMix;
  varying float vGain;
  void main() {
    vDist = aDist;
    vMix = aMix;
    vGain = aGain;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const frag = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uColor2;
  uniform float uSolo;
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
  varying float vDist;
  varying float vMix;
  varying float vGain;
  void main() {
    float rel = vDist - uShip;
    // Along its length the colour can lean toward a second one, and the glow can thin (where two branches
    // of a fork still lie on top of each other, each draws at half); solo puts it back to full.
    vec3 col = mix(uColor, uColor2, vMix);
    float gain = mix(vGain, 1.0, uSolo);
    // Hidden just around and behind the ship, full a little way ahead, thinning into the distance.
    float near = smoothstep(uNear.x, uNear.y, rel);
    float far = 1.0 - smoothstep(uFar.x, uFar.y, rel);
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
    gl_FragColor = vec4(col * pulse * boost, min(1.0, uOpacity * near * far * ends * boost * gain));
    #ifdef SHADE
    // The dark wall writes depth where it's solid, so wireframes outside the tube don't draw over it.
    if (gl_FragColor.a < 0.4) discard;
    #endif
  }
`;

export class WarpTunnel {
  readonly group = new THREE.Group();
  private mats: THREE.ShaderMaterial[] = [];

  /** `gap` and `speed`: spacing of the light pulses running down the tube, and how fast they go. */
  constructor(rail: Rail, color: THREE.ColorRepresentation, opts: { radius: number; neck: number; ramp: number; gap?: number; speed?: number; hoops?: number; fade?: [number, number];
    /** Only this stretch of the rail, and pushed off it sideways by `offset(d)` (a branch of a fork). */
    range?: [number, number]; offset?: (d: number) => number;
    /** How much the tube's wall blocks the view out (0 clear .. 1 solid). */
    shade?: number;
    /** Sides round the tube, and where (distance ahead of the ship) the glow fades in: [hidden, full]. */
    sides?: number; near?: [number, number];
    /** The dark wall hides what's outside the tube (depth-writing) instead of only dimming it. */
    solid?: boolean;
    /** Brightness of the lines and the faint skin. */
    lines?: number; skin?: number;
    /** Distance ahead over which the glow fades out (depth). */
    far?: [number, number];
    /** Extra brightness right by the ship, falling off over `nearBoost[1]` units ahead: [gain, distance]. */
    nearBoost?: [number, number];
    /** A second colour, and how far toward it the tube leans at distance d (0..1). */
    color2?: THREE.ColorRepresentation; mix?: (d: number) => number;
    /** How strongly the glow draws at distance d (0..1; the dark wall is unaffected). */
    gain?: (d: number) => number; }) {
    const len = rail.length;
    const fr = newFrame();
    const right = new THREE.Vector3();
    const SIDES = opts.sides ?? 12;
    // Cross-sections sit at whole multiples of STEP along the rail, wherever a piece starts, so the
    // pieces of one tube (the trunk and the branches of a fork) meet ring for ring, with no seam.
    const STEP = 4;
    const [d0, d1] = opts.range ?? [0, len];
    const k0 = Math.round(d0 / STEP), k1 = Math.max(k0 + 1, Math.round(d1 / STEP));
    const n = k1 - k0;
    const rows: THREE.Vector3[][] = [];
    const dists: number[] = [];
    for (let i = 0; i <= n; i++) {
      const d = Math.min(len, (k0 + i) * STEP);
      rail.frameAt(d, fr);
      right.crossVectors(fr.tan, fr.up).normalize();
      if (opts.offset) fr.pos.addScaledVector(right, opts.offset(d));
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
    }

    const make = (opacity: number, shade = false, boost = false) => {
      const m = new THREE.ShaderMaterial({
        vertexShader: vert,
        fragmentShader: frag,
        uniforms: {
          uColor: { value: new THREE.Color(color).multiplyScalar(shade ? 0.05 : 1) },
          uColor2: { value: new THREE.Color(opts.color2 ?? color).multiplyScalar(shade ? 0.05 : 1) },
          // The dark wall always draws whole.
          uSolo: { value: shade ? 1 : 0 },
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
    const mixAt = (d: number) => opts.mix?.(d) ?? 0;
    const gainAt = (d: number) => opts.gain?.(d) ?? 1;
    const lp: number[] = [];
    const ld: number[] = [];
    const lm: number[] = [];
    const lgn: number[] = [];
    const seg = (a: THREE.Vector3, da: number, b: THREE.Vector3, db: number) => {
      lp.push(a.x, a.y, a.z, b.x, b.y, b.z);
      ld.push(da, db);
      lm.push(mixAt(da), mixAt(db));
      lgn.push(gainAt(da), gainAt(db));
    };
    for (let i = 0; i <= n; i++) {
      // Hoops by absolute ring number, so they keep their rhythm from one piece to the next.
      if ((k0 + i) % (opts.hoops ?? 4) === 0) for (let s = 0; s < SIDES; s++) seg(rows[i][s], dists[i], rows[i][(s + 1) % SIDES], dists[i]);
      if (i < n) for (let s = 0; s < SIDES; s += 2) seg(rows[i][s], dists[i], rows[i + 1][s], dists[i + 1]);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    lg.setAttribute('aDist', new THREE.Float32BufferAttribute(ld, 1));
    lg.setAttribute('aMix', new THREE.Float32BufferAttribute(lm, 1));
    lg.setAttribute('aGain', new THREE.Float32BufferAttribute(lgn, 1));
    const lines = new THREE.LineSegments(lg, make(opts.lines ?? 0.9, false, true));
    // Revealed on the pause map, only the lines show (the skin and wall would pile up into a blur).
    (lines.material as THREE.ShaderMaterial).uniforms.uGain.value = 0.5;
    lines.frustumCulled = false;

    // Skin: a faint triangle tube.
    const sp: number[] = [];
    const sd: number[] = [];
    const sm: number[] = [];
    const sgn: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= n; i++) {
      for (let s = 0; s < SIDES; s++) {
        const p = rows[i][s];
        sp.push(p.x, p.y, p.z);
        sd.push(dists[i]);
        sm.push(mixAt(dists[i]));
        sgn.push(gainAt(dists[i]));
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
    sg.setAttribute('aMix', new THREE.Float32BufferAttribute(sm, 1));
    sg.setAttribute('aGain', new THREE.Float32BufferAttribute(sgn, 1));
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

  /** Fade the whole tube (1 as built .. 0 gone), e.g. the branch of a fork you didn't take. */
  fade(k: number) {
    for (const m of this.mats) {
      m.userData.base ??= m.uniforms.uOpacity.value;
      m.uniforms.uOpacity.value = m.userData.base * k;
    }
    this.group.visible = k > 0.001;
  }

  /** Draw the glow whole all along (0 as built .. 1 whole): the branch of a fork you took, once the other is fading. */
  solo(k: number) {
    for (const m of this.mats) if (!m.defines.SHADE && m.blending !== THREE.NormalBlending) m.uniforms.uSolo.value = k;
  }

  /** Show the whole tube, brighter (0 as flown .. 1 all of it), for the pause map. */
  reveal(k: number) {
    for (const m of this.mats) m.uniforms.uReveal.value = k;
    // The solid wall stops writing depth while revealed (from far off it would blot out the map).
    const shade = (this.group.children[0] as THREE.Mesh).material as THREE.ShaderMaterial;
    const solid = 'SHADE' in shade.defines && k < 0.01;
    shade.depthWrite = shade.polygonOffset = solid;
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
