import type { Body } from './body';
import type { Link } from './structures';
import { keyShielded } from './structures';

/**
 * What you're meant to be doing. Two parts:
 *  - a standing objective in the HUD, worked out fresh from the world each frame: the overall goal
 *    (reach Crown, then open every route) and the next concrete step toward it here;
 *  - mission banners at the turning points (first route open, a new world, Crown reached, a secret).
 */

export interface MissionView {
  body: Body;
  bodies: Body[];
  bombs: number;
  /** In a warp or a drop: the body you're heading for. */
  heading: Body | null;
}

export interface Objective {
  goal: string;
  step: string;
}

export interface Banner {
  title: string;
  text: string;
}

const CROWN = 'Crown';

export class Mission {
  /** Turning points already announced this game. */
  private seen = new Set<string>();

  /** The banner for something that just happened, the first time only. */
  once(id: string, banner: Banner): Banner | null {
    if (this.seen.has(id)) return null;
    this.seen.add(id);
    return banner;
  }

  start(): Banner {
    this.seen.clear();
    return {
      title: 'mission',
      text: 'Reach Crown, the red ringed world. Every warp out is locked: knock out a key fort’s guard turrets, then bomb its key.',
    };
  }

  /** A route just opened. */
  routeOpened(link: Link, v: MissionView): Banner | null {
    const all = allLinks(v.bodies);
    const open = all.filter((l) => l.open).length;
    if (open === all.length) {
      return this.once('all-open', { title: 'every route open', text: `All ${all.length} routes in the system are open.` });
    }
    return this.once('first-route', { title: 'route open', text: 'A warp gate floats over the open window. Climb high and fly through it.' });
  }

  /** Arrived somewhere (by warp or hole). */
  arrived(b: Body, v: MissionView): Banner | null {
    if (b.name === CROWN) {
      const all = allLinks(v.bodies);
      return this.once('crown', {
        title: 'crown reached',
        text: `Now open every route in the system: ${all.filter((l) => l.open).length} of ${all.length} so far.`,
      });
    }
    if (b.inverted) {
      return this.once('hollow', { title: 'secret found', text: `${b.shell?.name ?? 'This world'} is hollow. Crack the crystal caches for weapons, then skim the hole to get back out.` });
    }
    if (b.links.some((l) => l.to.name === CROWN)) {
      return this.once('crown-route', { title: b.name, text: 'The route to Crown leaves from here.' });
    }
    if (b.gift) return this.once(`gift:${b.name}`, { title: b.name, text: `New ground. ${b.name}’s keys drop ${b.gift}.` });
    return null;
  }

  objective(v: MissionView): Objective {
    const all = allLinks(v.bodies);
    const crown = v.bodies.find((b) => b.name === CROWN);
    const reached = !crown || crown.visited;
    const goal = reached ? `open every route · ${all.filter((l) => l.open).length}/${all.length}` : 'reach Crown';
    if (v.heading) return { goal, step: `→ ${v.heading.name}` };

    const b = v.body;
    if (b.inverted) {
      const left = b.structures.filter((s) => s.kind === 'cache' && s.alive).length;
      return { goal, step: left ? `crack the caches · ${left} left` : `skim the hole back out → ${b.shell?.name ?? ''}` };
    }

    // Where to next: toward Crown, then toward any world with a route still locked.
    const wanted = reached ? (o: Body) => o.links.some((l) => !l.open) : (o: Body) => o === crown;
    if (wanted(b) && reached) {
      const l = nearestLocked(b);
      if (l) return { goal, step: keyStep(l, v.bombs, b) };
    }
    const hop = nextHop(b, wanted);
    if (!hop) return { goal, step: '' };
    return { goal, step: hop.open ? `fly through the warp gate → ${hop.to.name}` : keyStep(hop, v.bombs, b) };
  }
}

function allLinks(bodies: Body[]) {
  return bodies.flatMap((b) => b.links);
}

function keyStep(l: Link, bombs: number, b: Body) {
  const k = l.key;
  if (!k?.alive) return `fly through the warp gate → ${l.to.name}`;
  if (keyShielded(k)) return `destroy the guard turrets at the key → ${l.to.name}`;
  if (bombs > 0) return `bomb the key → ${l.to.name}`;
  return b.structures.some((s) => s.kind === 'depot' && s.alive) ? 'shoot a depot for bombs' : 'find bombs';
}

function nearestLocked(b: Body) {
  return b.links.find((l) => !l.open && l.key?.alive && !keyShielded(l.key))
    ?? b.links.find((l) => !l.open) ?? null;
}

/**
 * First link out of `from` on the cheapest way to a body matching `wanted`. Open routes cost 1, locked
 * ones 3 (you'd have to break in first), so an open detour beats a locked shortcut.
 */
function nextHop(from: Body, wanted: (b: Body) => boolean): Link | null {
  const dist = new Map<Body, number>([[from, 0]]);
  const first = new Map<Body, Link>();
  const todo = new Set<Body>([from]);
  while (todo.size) {
    let cur: Body | null = null;
    for (const b of todo) if (!cur || dist.get(b)! < dist.get(cur)!) cur = b;
    todo.delete(cur!);
    if (cur !== from && wanted(cur!)) return first.get(cur!) ?? null;
    for (const l of cur!.links) {
      const d = dist.get(cur!)! + (l.open ? 1 : 3);
      if (d < (dist.get(l.to) ?? Infinity)) {
        dist.set(l.to, d);
        first.set(l.to, cur === from ? l : first.get(cur!)!);
        todo.add(l.to);
      }
    }
  }
  return null;
}
