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
    hull: 5,
    invuln: 1.2,
    rollMax: 0.7,
  },
  // Altitude band: [min, base + scale / gravity]. Heavier bodies squeeze the band.
  band: { min: 1.5, base: 4, scale: 14 },
  transfer: {
    chargeTime: 1.1,
    windowAngleDeg: 60, // launch window: angular radius around the point facing the target
    railSpeed: 90,
    rampDist: 140, // distance over which speed ramps and the corridor opens/closes at each end
    strafeAccel: 10,
    strafeSpeed: 24,
    strafeRadius: 9,
    ringSpacing: 70, // one gate per this many units of rail
    rocksPerUnit: 0.06,
  },
  enemies: { count: 8, speed: 12, turnRate: 1.4, hitRadius: 1.6, spawnMinDist: 70, spawnMaxDist: 150 },
  camera: { back: 10, up: 4.2, lookAhead: 14, lookDown: 2.5, lerp: 5, fov: 70, transitFov: 90 },
};
