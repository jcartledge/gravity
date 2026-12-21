# Future ideas

Parked for later stages. Not planned for stage one.

## Bombs

- **Clearing a key area by bombing.** Today a bomb kills ground defences within about 7 units (one bomb per guard turret, flak or depot), kills low flyers within about 10, and cancels enemy bullets within 7. The guards sit about 15 units from the key, and a shielded key shrugs bombs off, so bombing a fort clear costs 3–6 bombs before the key itself. Options if bombing should become a real tactic:
  - a bigger blast
  - a hit on the shield dome carries damage down the tethers to the guards
  - a rare heavy bomb pickup

## Satellites

Stage one has a satellite for every locked route, orbiting the world it leaves from in its destination's colour. When the route opens, the satellite flies to Crown and parks over the master key. They're markers only. Later they could act, and the obvious partner is stealth: today a healthy hull only looks cloaked (nearly see-through), and nothing in the game reacts to it.

- **Spotter.** A satellite passing overhead scans the ground. A healthy cloak slips by it; a damaged one gets you marked, and nearby enemies converge on you. Repairs would matter for more than survival.
- **Orbital strike.** A marked ship, or any ship on a world with many locked routes, draws a telegraphed strike from the satellite overhead. The core fight's strikes (`strikes.ts`) already do the ring-and-beam warning. Satellites are out of reach above the band, so the only way to stop one is to open its route, which makes each world calm down as you clear it.
- **Shield relay.** While overhead, it strengthens its key's shield, with a tether down to the key. This overlaps with the guard turrets.
- **Turncoat.** Once its route opens, it escorts you for a while before leaving for Crown.

## Enemy fire

- **Hardened bullets.** Your shots knock out plain enemy bullets (and are spent doing it). A tougher kind of bullet that only a pierce shot can stop would give pierce a defensive job and make later worlds harder to carve into. It should look different at a glance (heavier, another colour), so you know which streams your guns can clear.

## Waves (in progress)

Agreed direction: waves recur forever (no finite runs), paced like a shoot-'em-up, kept simple: a wing per world, spreading along open routes (weighted down per hop). Built: the five wings (Kettle raiders, Mire sowers, Vane lattice, Halo strafers, Crown wardens), route-spread decks, rank, tempo from clear speed, standing down at forts.

Parked, maybe later:

- **Cancel on clear and chain.** The last kill of a wave turns its bullets into score shards; back-to-back clears without a hit build a multiplier.
- **Mixed waves.** At high rank, two wings in one wave.
- **Crown's tethered pairs.** Members in pairs, one shielded until its partner dies; hardened bullets only pierce clears.
- Dropped: a guarded flagship, and an ace (a marked member carrying a pickup).
