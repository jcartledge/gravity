# Architecture

How the code fits together, and what its short names mean. The comments at the top of each file cover the detail. Future ideas are in `IDEAS.md`.

Gravity is a browser game: TypeScript, three.js and Vite. Shapes are built in code and sound is synthesised live, so there are no asset files. Pushing to `main` deploys to GitHub Pages. `npm run build` type-checks, and `npm run replay` checks that a change hasn't altered how the game plays (see Testing).

## The frame

`main.ts` owns the renderer and the loop. Each frame it calls:

1. `game.tick(dt)`, which applies the pause easing and then calls `game.update(dt)`. That moves everything, then the camera, music and HUD.
2. `game.settleMatrices()`, which replaces three.js's own matrix pass. Worlds you aren't near only update every third frame.
3. `composer.render()`: scene, bloom, hull-hit jolt, output. The radar is drawn on top.

`dt` is capped at 1/30 s, and `update` scales it again for slow motion. Use `realDt` for anything that shouldn't slow down. Phones are capped at 60 fps in `main.ts`.

## Position on a world

This is the idea everything else rests on. Anything on a world is stored as:

- `u`: unit vector from the world's centre to the thing (where it is)
- `f`: unit vector along the surface, at right angles to `u` (where it's heading)
- `alt`: height above the surface

`sphere.ts` moves and turns `u` and `f`. `Body` converts them to world space (`worldPos`, `locate`, `upAt`). Distance along the ground is the angle between two `u`s times the radius.

Some worlds are **inverted**: you fly on the inside of the shell. `u` still points outward, but altitude is measured inward and up is `-u`. Use `body.orbit(alt)`, `body.upAt(u)` and `body.sign` rather than `radius + alt` or `u`, and both cases work.

All of this assumes a sphere. A world of another shape would need its own version of it.

## Game state

`Game` in `game.ts` holds the ship and the rules, and connects the other systems. What's happening now is in a few fields, which vary independently, so check a new feature against each of them:

| Field | Meaning |
| --- | --- |
| `transit` | The trip in progress, or null if you're flying on `current`. `kind` is `warp`, `hole` or `slide`. `mode` (`surface` or `transit`) and `bound` (the world you're on or headed for) are worked out from it |
| `phase` | The fight inside Kettle: `off`, `anchors`, `flip` (turning over onto the core), `core`, `dying` |
| `state` | What's happening to you: `playing`, `shipLost` (out of body, then back), `gameOver` (until a key's pressed) or `won` (then a new game). One at a time, each with its own timers |
| `invuln` | Above 0 while nothing can hurt you |
| `demo` | The autopilot is flying |
| `paused` | Paused. `pauseK` eases it in and out |

Use the named checks rather than testing the fields again: `ended`, `over`, `flying`, `alive` and `canBeHurt`.

Changes of place go through a few functions, whatever caused them:

- `clearField()` removes enemies, shots, bombs and pickups. `leaveSurface()` calls it on the way into a transit.
- `enterWorld(body)` starts a world once the ship has been placed on it: gates, radar, enemies, a moment's cover.
- `stopFight()` drops the fight inside Kettle.

`reset()` starts a new game. It rebuilds the worlds but keeps the same `Game`, so any new per-game field must be reset there too.

`beats` is a list of functions to run after a delay in game time. Use it instead of `setTimeout`, so pausing and slow motion work.

## Sound

Effects, music and radio each have their own file, and meet at `sfx` and `music` in `audio.ts`: a level each, one shared reverb, room and echo, then the mix compressor and limiter. `Game` calls an effect by name with a `Pos` (from `at()`), and `follow()` re-aims it each frame while it rings.

An effect method starts with `ok(name, gap, prio)`, which rate-limits it and drops it when too much is playing (six of any one name at once; the oldest fades). Then either:

- `out()` and the building blocks (`tone`, `noise`, `fm`), synthesised live. For rare or one-off sounds, and any over 5 seconds.
- `baked(key, ...)` with the same building blocks in a recipe. For anything that plays often. It is rendered once into a few buffers (`bake.ts`) and replayed, about a third of the cost for a kill. Everything the recipe depends on must be in `key`, from a small set of values, since each one takes memory. Pitch changes go in `rate`. In a recipe use `d.context`, not `this.ctx`.

Levels live in one table, `MIX` in `audio.ts` (kills are set by size in `killLevel`). Set a new effect's level there. Effects share a saturator and compressors with the music's limiter after them, so anything heavy in sub-bass pushes everything into the same level: give a boom a knock above 200 Hz, which phones can play, rather than more sub. `clearRoom()` drops whatever else is ringing, for the few sounds that must be heard.

Baked effects with a world position have Doppler: `game.doppler()` sets the shift from how fast you're closing on the source, tuned in `CFG.doppler`. Pass a moving source's velocity to `at()`, or it will shift as if standing still. Use `still` for a sound whose pitch means something, like the boss hits.

Your guns and engine are silent on purpose. Effects are for things that happen, not for anything constant.

The waves' motifs (`motif.ts`) are a `Layer`: they play over whichever track is on, on that track's steps, through `music.over()`. Each wing has its own 90s lead sound and riff in `FIGURES`. Each frame `Game` tells it which wing is here, how much of it is left (it drops notes to match, and the echo comes up) and where it is (pan, and duller further off). It ducks under the track's kicks, which `Base.kick` reports; a track with a kick of its own should call `m.kicked(t, vol)`. A track that changes chord says so in `root(n)`, and one with a tune of its own should hold back while `m.led`. A new wing needs a figure, with a level measured against the tracks.

Unplug every one-shot sound when it ends. Finished Web Audio nodes left connected keep costing the audio thread until the garbage collector finds them, and on a phone the sound breaks up after a few minutes. Effects do this for you; push any other node you connect to a shared one onto `this.effect.nodes`. In `music.ts`, call `free()` for each note, and send to the song's own `verb` and `echo`, not the shared ones.

`tools/sfx` plays every effect and collects a verdict on each (`npm run dev`, then `/tools/sfx/`). `#perf` shows how many effect sources are playing.

## Where things live

| Area | Files |
| --- | --- |
| Rules, ship, weapons, camera | `game.ts` |
| Tuning numbers | `config.ts` (`CFG`); per-enemy numbers are in `enemies.ts` |
| Worlds and surface maths | `world.ts` (the layout), `body.ts`, `sphere.ts`, `rings.ts` |
| Things on the ground | `structures.ts`, `bombs.ts` |
| Enemies and boss | `enemies.ts`, `waves.ts`, `lattice.ts` (the boss), `strikes.ts` |
| Pickups and weapon levels | `powerups.ts` |
| What spreads along open routes (waves, weapons) | `reach.ts` |
| Travel between worlds | `rail.ts`, `warptunnel.ts`, `slide.ts`, `tubehazards.ts`, `transferfx.ts` |
| Route markers in the sky | `routes.ts`, `satellites.ts` |
| Looks | `meshes.ts` (`wire()` makes the line style), `fx.ts`, `blasts.ts`, `jolt.ts` |
| Screen | `hud.ts`, `radar.ts`, `vectortext.ts`, `soundpanel.ts`, `fullscreen.ts` |
| Sound | `audio.ts` (effects), `bake.ts` (effects rendered ahead), `music.ts`, `motif.ts` (the waves' tune), `radio.ts` (voice) |
| Controls | `input.ts`, written to by `touch.ts`, `mouse.ts` and `gamepad.ts`; `autopilot.ts` stands in for it |
| Performance readout | `perf.ts` |
| Sound and voice labs, mockups | `tools/` |

Only `main.ts` and `perf.ts` import `game.ts`. Other systems report back through callbacks that `Game` passes in (`EnemyEvents`, `StructEvents`, `LatticeHost`). Keep it that way.

Some code looks worlds up by name, such as the music choice in `game.ts` and each wing's `home` in `waves.ts` and each weapon's in `powerups.ts`. Search for the name before renaming a world.

## Glossary: the game

| Term | Meaning |
| --- | --- |
| body, world | A planet, or the inside of one (`Body`) |
| band | The range of altitudes you can fly in. Heavier worlds have a thinner one |
| tier | How deep into the system a world is, from 0. Affects difficulty and drops |
| shell, interior | The world around this one, and the world inside it |
| hollow | The world inside Mire. Comments also use it for any interior |
| chamber, Crucible | The inside of Kettle, where the last fight starts |
| core | The small world at the centre of the chamber, where the last fight ends |
| anchor | One of the masts in the chamber that protect the core |
| Lattice | The boss on the core. Also the name of Vane's wing, which is unrelated |
| link, route | A one-way connection between worlds. Opened by bombing its key |
| key, guards | What locks a route, and the turrets holding up its shield |
| window, gate | The area facing a linked world, and the hoop over it that you fly through |
| hatch, hole | The lid over a way through a shell, and the way through |
| beacon, master | On Crown: one marker per route, and the master key they unlock |
| final gate, slide | Opened by the master key; the long tube from Crown into Kettle |
| depot, cache | Shoot or bomb for bombs, or for a weapon |
| mod, loadout, pod | A weapon type, the levels you hold, and the small craft beside you that fire them. On the slide, a pod is a pickup to fly through |
| native, home | The world a wing or a weapon comes from. Both spread from there along open routes, rarer with each hop. Weapons: Kettle blast, Mire spread, Vane seek, Halo pierce; Crown has none of its own. The Hollow has all four, those whose home you haven't visited being rarer |
| carrier | An enemy that will drop the pickup shown over it |
| spill, rescue | A level of a weapon thrown out ahead when a hit (or a lost ship) takes it, and catching it again |
| dry | The few seconds after a rescue with no new weapons on offer |
| pay | How fast a wave has to be cleared to leave a pickup. Set per wave from its size and toughness. Short of bombs with no depot left, any clear pays bombs |
| wave, wing | A squadron that flies with you, and the type of squadron (each world has one, and it always flies the first wave when you arrive) |
| rank | How hard a world's waves are now, from 0 to 1. Rises as you clear them quickly |
| roster | A world's ordinary enemies: how many, and the mix |

## Glossary: short names in code

| Name | Meaning |
| --- | --- |
| `arc` | Distance along the ground: `body.arc(a, b)` |
| `u`, `f`, `alt` | Position, heading and height on a world (above) |
| `vAlt` | Climb speed |
| `pos`, `fwd`, `up` | The ship in world space |
| `b` | Usually a `Body`; in bullet code, a bullet |
| `s`, `e`, `l` | A structure, an enemy, a link |
| `tr`, `fr` | The current `transit`, and the rail's position and directions at this point |
| `ox`, `oy`, `vx`, `vy` | In a warp: offset from the rail, and its speed |
| `th`, `h` | On the slide: angle round the tube, and height off its wall |
| `F` | In `game.ts`, the fight inside Kettle; in `waves.ts`, the enemy field |
| `S`, `T`, `E` | Usually a section of `CFG`: ship, transfer, enemies |
| `k` | A 0 to 1 progress or strength, or a scale factor |
| `cd` | Cooldown, in seconds |
| `tele` | An enemy is warning that it's about to attack |
| `tmp`, `tmp2`, `v1`... | Shared scratch vectors, reused to avoid garbage. Never keep a reference to one |

## Testing

`npm run replay -- main` plays about 20 seeded games on `main` and on your working tree, and compares them frame by frame. A refactor should come out the same. If a change is meant to alter play, it shows where the games part. It takes about a minute, and half that once `main`'s games are cached. It can't judge looks or sound.

Scenarios are in `tools/replay/scenarios.mjs`. An `expect` step states something that must stay true, which is the way to pin down a fixed bug.

By hand:

- `1`–`6` jump, from anywhere but a transit, to Kettle, Halo, Mire, the Hollow, Vane and Crown; `7` the slide, `8` the chamber, `9` the core. Hold Shift to arrive fully armed. `0` on the core breaks the Lattice's current stage.
- `O` toggles the autopilot, which also starts after 5 seconds without input.
- Add `#perf` to the URL for the frame readout, or `#kettle` / `#core` to start in the last fight.
