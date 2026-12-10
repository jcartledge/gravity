// All the feel-tuning numbers live here.
export const CFG = {
  ship: {
    speed: 22,
    boostSpeed: 40,
    speedLerp: 3,
    turnRate: 2.2, // rad/s
    climbAccel: 42,
    gravPull: 5, // multiplied by body gravity
    altDamping: 3,
    maxClimbSpeed: 14,
    fireInterval: 0.08,
    bulletSpeed: 110,
    bulletLife: 0.55,
    hull: 3,
    invuln: 1.2,
    rollMax: 0.7,
  },
  // Altitude band: [min, base + scale / gravity]. Heavier bodies squeeze the band.
  band: { min: 1.5, base: 4, scale: 14 },
  transfer: {
    chargeTime: 1.1,
    windowAngleDeg: 35, // launch window: angular radius around the point facing each linked body
    railSpeed: 90,
    rampDist: 140, // distance over which speed ramps and the corridor opens/closes at each end
    strafeAccel: 10,
    strafeSpeed: 24,
    strafeRadius: 9,
    ringSpacing: 70, // one gate per this many units of rail
    rocksPerUnit: 0.06,
  },
  // Per-kind behaviour numbers live with the behaviours in enemies.ts; rosters live on the bodies.
  enemies: {
    spawnMinDist: 70,
    spawnMaxDist: 150,
    respawnRate: 0.5, // chance/s to top up the roster
    grace: 2.5, // seconds after arrival before anything fires
    fireRange: 110, // arc distance; nothing fires at you from over the horizon
    bulletLife: 6,
    bulletHitRadius: 0.85,
    mercyRadius: 16, // bullets cleared around you when you're hit
    maxBullets: 1500,
  },
  bomb: {
    gravity: 12, // fall acceleration, × body gravity
    dropSpeed: 3, // initial downward kick
    radius: 7,
    cooldown: 0.35,
    start: 5,
    max: 9,
    perDepot: 2,
    minOnArrival: 3, // topped up to this on capture so you can always crack at least one key
  },
  power: {
    cap: 6, // total mod levels; at the cap a new pickup pushes the oldest off
    life: 14,
    magnetRadius: 14,
    magnetSpeed: 40,
    collectRadius: 2.4,
    hullChance: 0.1, // of a drop being a hull repair, when damaged
    drop: { drone: 0.1, lancer: 0.3, spinner: 0.6, dasher: 0.2, turret: 0.35, depot: 0, key: 1 } as Record<string, number>,
    spreadAngle: 0.13, // rad between spread streams
    seekInterval: 0.5, // seconds between homing shots at level 1 (÷ level)
    seekSpeed: 75,
    seekTurn: 4.5, // rad/s
    seekLife: 1.5,
    seekRange: 70,
    blastBase: 1.4, // splash radius = base + perLevel × level
    blastPerLevel: 1.2,
  },
  camera: { back: 10, up: 4.2, lookAhead: 14, lookDown: 2.5, lerp: 5, fov: 70, transitFov: 90 },
  demoIdle: 45, // seconds without a key press before the demo takes over
};
