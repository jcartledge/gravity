// The two halves of a replay that run inside the page. Each is sent over as source, so it can only use its argument.

/** Before the game loads: seeded random numbers, a clock that only moves when told, no frames, no sound. */
export function install(seed) {
  let s = seed >>> 0;
  const R = (window.__replay = { now: 0, draws: 0 });
  Math.random = () => {
    R.draws++;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  performance.now = () => R.now;
  Date.now = () => R.now;
  window.requestAnimationFrame = () => 0;
}

/** Play a scenario, one record per frame. */
export function run({ frames, steps }) {
  const g = window.game, R = window.__replay;
  const proto = Object.getPrototypeOf(g);
  const methods = Object.getOwnPropertyNames(proto).filter((n) => n !== 'constructor' && typeof Object.getOwnPropertyDescriptor(proto, n).value === 'function');
  const called = new Set();
  for (const n of methods) {
    const f = proto[n];
    proto[n] = function (...a) { called.add(n); return f.apply(this, a); };
  }

  // Everything asked of the sound, the voice and the messages, in order.
  let log = [];
  const spy = (o, name, only) => {
    for (let p = Object.getPrototypeOf(o); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      for (const n of Object.getOwnPropertyNames(p)) {
        if (n === 'constructor' || (only && !only.includes(n)) || Object.hasOwn(o, n)) continue;
        const f = Object.getOwnPropertyDescriptor(p, n).value;
        if (typeof f !== 'function') continue;
        o[n] = (...a) => {
          log.push(`${name}.${n}(${a.filter((x) => typeof x !== 'object' && typeof x !== 'function').join()})`);
          return f.apply(o, a);
        };
      }
    }
  };
  g.audio.start = () => {};
  spy(g.audio, 'audio');
  spy(g.radio, 'radio', ['say']);
  spy(g.shouts, 'text', ['show', 'clear']);
  spy(g.hud, 'hud', ['banner', 'callout', 'hit', 'flash', 'ships', 'autopilot']);

  // Versions before the player's state was one field: read it from the ones it replaced.
  if (!('state' in g)) {
    Object.defineProperty(g, 'state', { get: () => ({ kind: g.gameOver > 0 ? 'gameOver' : g.won > 0 ? 'won' : g.ghost > 0 ? 'shipLost' : 'playing', left: g.ghost }) });
  }

  const v = (p) => [p.x, p.y, p.z];
  const sum = (l, f) => l.reduce((n, x) => n + f(x), 0);
  const record = () => {
    const tr = g.transit;
    const all = g.bodies.flatMap((b) => b.structures);
    const o = {
      draws: R.draws, mode: g.mode, phase: g.phase, world: g.current.name, demo: g.demo, paused: g.paused, pauseK: g.pauseK,
      transit: tr && [tr.kind, tr.target.name, tr.dist, tr.speed, tr.ox, tr.oy, tr.wall, tr.rocks.length, tr.rings.length],
      u: v(g.u), f: v(g.f), alt: g.alt, vAlt: g.vAlt, speed: g.speed, pos: v(g.pos), up: v(g.up), roll: g.roll,
      hull: g.hull, lives: g.lives, score: g.score, bombs: g.bombs, mods: g.loadout.stack.join(),
      reaches: g.playerView.reaches ? ['spread', 'seek', 'blast', 'pierce'].filter((m) => g.playerView.reaches(m)).join() : '',
      state: g.state.kind, stateLeft: g.state.left ?? 0, invuln: g.invuln, slowmo: g.slowmo,
      charge: g.charge, stranded: g.stranded, beats: g.beats.length, masterWave: g.masterWave, strikeCd: g.strikeCd,
      hudHidden: document.getElementById('hud').classList.contains('paused'),
      juice: [g.shake, g.rumble, g.bloomBoost, g.fovKick, g.hitTint],
      enemies: [g.field.enemies.length, sum(g.field.enemies, (e) => e.pos.x + e.pos.y * 2 + e.pos.z * 3 + e.hp)],
      shots: [g.field.bullets.list.length, sum(g.field.bullets.list, (b) => b.pos.x + b.pos.y * 2 + b.pos.z * 3)],
      mine: [g.bullets.length, g.bombSys.list.length, g.strikes.list.length],
      pickups: g.pickups.list.map((p) => p.kind).join(),
      wave: [g.field.waves.state, g.field.waves.rank],
      lattice: g.lattice && [g.lattice.stage, v(g.lattice.u)],
      standing: [sum(all, (s) => (s.alive ? 1 : 0)), sum(all, (s) => (s.alive && Number.isFinite(s.hp) ? s.hp : 0)), sum(all, (s) => (s.mesh.visible ? 1 : 0))],
      open: sum(g.bodies, (b) => b.links.filter((l) => l.open).length), visited: g.bodies.filter((b) => b.visited).map((b) => b.name).join(),
      gates: [g.gates.length, !!g.finalGate, g.beacon.children.length, g.beacon.visible, v(g.beacon.position)],
      radar: g.radar.body?.name,
      camera: [...v(g.camera.position), ...g.camera.quaternion.toArray(), g.camera.fov],
      scene: g.scene.children.length, ship: g.shipMesh.visible,
      log,
    };
    log = [];
    return JSON.stringify(o);
  };

  const key = (code, shiftKey = false) => {
    for (const type of ['keydown', 'keyup']) dispatchEvent(new KeyboardEvent(type, { code, shiftKey, cancelable: true }));
  };
  const act = {
    key: (s) => key(s.key, s.shift),
    hold: (s) => dispatchEvent(new KeyboardEvent('keydown', { code: s.hold })),
    release: (s) => dispatchEvent(new KeyboardEvent('keyup', { code: s.release })),
    // Lose what's left of the hull, `lose` hits' worth.
    lose: (s) => { for (let i = 0; i < s.lose; i++) g.hurt(); },
    arm: () => { for (const b of g.bodies) for (const l of b.links) if (l.key?.alive) for (const x of [...(l.key.guards ?? []), l.key]) if (x.alive) g.structs.kill(b, x); },
    // Open one route, by breaking its key: 'Kettle>Mire'.
    open: (s) => {
      const [from, to] = s.open.split('>');
      const b = g.bodies.find((x) => x.name === from);
      const { key } = b.links.find((l) => l.to.name === to);
      for (const x of [...(key.guards ?? []), key]) if (x.alive) g.structs.kill(b, x);
    },
    startTransit: (s) => g.startTransit(g.bodies.find((b) => b.name === s.startTransit)),
    skipStage: () => g.lattice?.skipStage(),
  };
  const failures = [];
  const out = [record()];
  const seen = new Set();
  const queue = [...steps];
  for (let i = 0; i < frames; i++) {
    while (queue.length && queue[0].at <= i) {
      const s = queue.shift();
      // `expect` steps check the last frame's record.
      const last = s.expect && JSON.parse(out.at(-1));
      for (const [k, want] of Object.entries(s.expect ?? {})) if (JSON.stringify(last[k]) !== JSON.stringify(want)) failures.push(`frame ${i}: ${k} is ${JSON.stringify(last[k])}, not ${JSON.stringify(want)}`);
      for (const k of Object.keys(s)) act[k]?.(s);
    }
    R.now += 1000 / 60;
    g.tick(1 / 60);
    // Only drawing uses these (and it's half the time a frame takes), so just often enough to see it still runs.
    if (i % 30 === 0) g.settleMatrices();
    seen.add(g.transit ? `${g.transit.kind}>${g.transit.target.name}` : g.current.name);
    out.push(record());
  }
  return { failures, frames: out, methods, called: [...called], summary: `score ${g.score}, lives ${g.lives}, ${[...seen].join(' ')}` };
}
