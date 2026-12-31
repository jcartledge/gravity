import type { Body } from './body';

// What a world is native to spreads from it along open routes: its wing of waves (waves.ts) and its weapon
// (powerups.ts). Bombing a key sends both on to the world it opens, thinner with each hop, and a route back
// to an earlier world brings the later ones home with you.

/** Each hop from its home multiplies the chance of a thing turning up by this. */
const FALLOFF = 0.5;

/** Of these things, the ones whose home reaches `body` through open routes, by hops. */
export function reaching<T extends { home: string }>(things: T[], body: Body, bodies: Body[]) {
  // Inside a shell (the hollow, the chamber, the core) you get what reaches the world outside.
  while (body.shell) body = body.shell;
  const out: { thing: T; hops: number; weight: number }[] = [];
  for (const thing of things) {
    const home = bodies.find((b) => b.name === thing.home);
    if (!home) continue;
    const hops = hopsAlongOpen(home, body);
    if (hops < 0) continue;
    out.push({ thing, hops, weight: FALLOFF ** hops });
  }
  return out;
}

/** Fewest open routes from `a` to `b` (0 for itself), or -1 if they don't connect yet. */
function hopsAlongOpen(a: Body, b: Body) {
  const seen = new Map<Body, number>([[a, 0]]);
  const queue = [a];
  while (queue.length) {
    const c = queue.shift()!;
    const d = seen.get(c)!;
    if (c === b) return d;
    for (const l of c.links) {
      if (!l.open || seen.has(l.to)) continue;
      seen.set(l.to, d + 1);
      queue.push(l.to);
    }
  }
  return -1;
}
