// All the feel-tuning numbers live here.
export const CFG = {
  ship: {
    speed: 40, // default cruise
    speedLerp: 3,
    turnRate: 3, // rad/s
    climbAccel: 62,
    gravPull: 5, // multiplied by body gravity
    altDamping: 3,
    maxClimbSpeed: 18,
    fireInterval: 0.08,
    bulletSpeed: 110,
    bulletLife: 0.55,
    hull: 3,
    lives: 3,
    respawnInvuln: 2.5,
    gameOverTime: 5,
    invuln: 1.2,
    rollMax: 0.7,
  },
  // Altitude band: [min, base + scale / gravity]. Heavier bodies squeeze the band.
  band: { min: 1.5, base: 4, scale: 14 },
  transfer: {
    // Warp gate: a hoop floating at the top of the band over each open window. Fly into it to launch.
    // Its size follows the band (30% of its height, within these limits), and its centre sits half
    // a radius below the ceiling, so you have to be up high to go through it on any world.
    gateMin: 2.2,
    gateMax: 4.5,
    gateReach: 1.5, // extra horizontal capture beyond the hoop's radius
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
    // Bombs are thrown forward faster than you fly, so they land (and explode) ahead of you.
    // Planet gravity sets the range: heavy worlds drop them short, light worlds lob them long.
    gravity: 24, // fall acceleration, × body gravity
    throwForward: 25, // added to ship speed
    throwUp: 2,
    radius: 7,
    cooldown: 0.35,
    start: 0,
    max: 9,
    perDepot: 2,
    supplyDelay: 2.5, // seconds trapped (no route out, too few bombs for any key, no depots) before a supply drops
    supplyDist: 45, // how far ahead of you it lands
    minOnArrival: 0, // topped up to this on capture (0: bombs are earned; see supplyDelay)
  },
  power: {
    cap: 6, // total mod levels; at the cap a new pickup pushes the oldest off
    life: 14,
    magnetRadius: 14,
    magnetSpeed: 40,
    collectRadius: 2.4,
    hullChance: 0.1, // of a drop being a hull repair, when damaged
    drop: {
      drone: 0.1, lancer: 0.3, spinner: 0.6, dasher: 0.2,
      leech: 0.04, minelayer: 0.35, splitter: 0.2, splitter2: 0.08, splitter3: 0.03,
      turret: 0.35, flak: 0.4, depot: 0, key: 1, anchor: 1, vent: 1,
    } as Record<string, number>,
    tierDrop: [0.45, 0.7, 0.9, 1], // drop chances × this, by body tier
    spreadAngle: 0.13, // rad between spread streams
    seekInterval: 0.5, // seconds between homing shots at level 1 (÷ level)
    seekSpeed: 75,
    seekTurn: 4.5, // rad/s
    seekLife: 1.5,
    seekRange: 70,
    blastBase: 1.4, // splash radius = base + perLevel × level
    blastPerLevel: 1.2,
  },
  camera: {
    // Surface: high, looking well ahead. The aim is worked out from the field of view so the ship sits
    // at the same height on any screen: shipFrame is how far down it sits, as a fraction of half the view.
    surface: { back: 6.5, up: 11, shipFrame: 0.65, lookDown: 0 },
    // Transfers: just as close, but a lower chase angle so strafing reads well.
    transit: { back: 6.5, up: 3.5, lookAhead: 12, lookDown: 1.5 },
    // Top-down (surface only, toggled): high over the ship, tipped just forward, heading up the screen.
    top: { back: 0, up: 30, lookAhead: 14, fov: 62 },
    lerp: 5,
    fov: 77,
    transitFov: 90,
  },
  autopilotIdle: 5, // seconds with no input before the autopilot takes over
  hatchSpot: 70, // a hidden hatch gets its (small) marker within this arc distance
};
