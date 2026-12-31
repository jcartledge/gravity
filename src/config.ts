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
    gameOverTime: 6,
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
    // The slide home: a wide tube you fly round the inside of, on its wall. Steer moves you round the
    // circumference (wallSpeed, units/s along the wall), climb lifts you off it toward the middle.
    slideRadius: 30,
    slideWallSpeed: 95,
    slideClimbSpeed: 14,
    slideHMin: 1.2,
    slideHMax: 10,
  },
  // Sounds bend as you pass their source: up to this many semitones sharp ahead of you and flat behind, at a
  // closing (or leaving) speed of `full`. `near` softens the turn from one to the other as you go right by.
  doppler: { up: 4, down: 10, full: 35, near: 4 },
  // Per-kind behaviour numbers live with the behaviours in enemies.ts; rosters live on the bodies.
  enemies: {
    spawnMinDist: 70,
    spawnMaxDist: 150,
    respawnRate: 0.5, // chance/s to top up the roster
    grace: 2.5, // seconds after arrival before anything fires
    fireRange: 110, // arc distance; nothing fires at you from over the horizon
    bulletLife: 4,
    burstLife: 2.2, // ring fragments from bursting orbs and mines: a short-range threat, gone soon after
    bulletHitRadius: 0.85,
    mercyRadius: 16, // bullets cleared around you when you're hit
    maxBullets: 1500,
    // Firing slots: this many shooters (plus the world's tier) may be firing at once; a shooter holds
    // its slot while it keeps firing and frees it after this many seconds quiet.
    shooters: 3,
    shooterHold: 1.0,
    shotCancelRadius: 0.9, // your shots knock out enemy bullets this close (a near-direct hit)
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
    // Waves pay them too. With too few for this world's next key and no depot left, any clear does (`waveSlow` for a
    // slow one). Otherwise a quick clear might, in place of a weapon: at this chance while you're short, and always
    // once your weapons are full.
    perWave: 2,
    waveSlow: 1,
    waveChance: 0.35,
    supplyDelay: 2.5, // seconds trapped (no route out, too few bombs for any key, no depots) before a supply drops
    supplyDist: 45, // how far ahead of you it lands
    minOnArrival: 0, // topped up to this on capture (0: bombs are earned; see supplyDelay)
  },
  power: {
    cap: 6, // total mod levels; at the cap nothing drops weapons (the build only changes when you're hit)
    // Levels per weapon. Drops of a weapon thin out as you level it (chance × (1 - level / branchMax)),
    // and stop once it's full.
    branchMax: 3,
    undiscovered: 0.25, // a hollow has every weapon, but one whose home world you haven't been to is this likely, next to 1
    life: 8,
    // A weapon knocked off by a hit throws one level out ahead, off to one side, to be chased down. So does a
    // ship lost: the last `shipSpill` weapon types it had. A rescued level lost again before you add to it is gone.
    spill: { life: 5, speed: 150, drag: 1.5, grace: 0.6, angle: [0.1, 0.24] }, // seconds, u/s, per second, seconds, rad off your heading
    shipSpill: 2,
    dryAfterRescue: 10, // seconds after catching one with no new weapons on offer: waves don't pay one, new enemies don't carry one
    magnetRadius: 6, // pickups only pull in once you're close: fly through the fight to get them
    magnetSpeed: 40,
    collectRadius: 2.4,
    // Carriers carry their weapon at these chances, rolled at spawn (see CARRIES); everything else drops nothing.
    drop: {
      drone: 0.15, minelayer: 0.2, splitter: 0.15, splitter2: 0.06, splitter3: 0.025, spinner: 0.25, dasher: 0.18,
    } as Record<string, number>,
    // ...scaled by world tier: drops thin out the deeper you go. (Kettle's are held back too: its waves are easy to cash in.)
    dropByTier: [0.6, 0.8, 0.65, 0.5],
    // Hull repairs, only while damaged: a carrier's drop comes as a repair instead this often (decided at the kill), and
    // turrets and flak (which carry no weapon) leave one at these chances.
    hullChance: 0.3,
    repair: { turret: 0.15, flak: 0.25 } as Record<string, number>,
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
};

/** A phone or tablet (touch is the main input): the render and audio budgets are set lower. */
export const MOBILE = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
