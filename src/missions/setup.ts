import { cross, DEG, type V3, norm, qbetween, scale, add } from '../core/vec.ts';
import { elementsToState } from '../core/orbit.ts';
import { build, costOf, type Design } from '../core/design.ts';
import { newVessel } from '../core/structure.ts';
import { assignFates } from '../core/hazards.ts';
import type { Sim } from '../core/sim.ts';
import type { Vessel } from '../core/types.ts';
import { def, massProps, reach } from '../core/vessel.ts';

/** Places a finished vessel directly into orbit. Altitudes in m, angles in degrees. */
export function placeInOrbit(
  s: Sim,
  d: Design,
  o: { body: string; pe: number; ap: number; inc?: number; lan?: number; phase?: number; crew?: string[]; id: string },
): Vessel {
  const u = s.u,
    b = u.sys.bodies[o.body],
    { craft, errors } = build(d, true);
  if (!craft) throw new Error(errors.join('; '));
  const v = newVessel(u, craft, d.name, 'craft', o.body, o.id),
    rp = b.radius + o.pe,
    ra = b.radius + o.ap;
  const st = elementsToState(
    b.mu,
    {
      sma: (rp + ra) / 2,
      ecc: (ra - rp) / (ra + rp),
      inc: (o.inc ?? 0) * DEG,
      lan: (o.lan ?? 0) * DEG,
      argp: 0,
      m0: (o.phase ?? 0) * DEG,
      epoch: u.ut,
    },
    u.ut,
  );
  v.r = st.r;
  v.v = st.v;
  v.q = qbetween([0, 0, 1], norm(st.v));
  v.launched = u.ut;
  assignFates(u, v, 'high');
  v.kind = v.parts.some((p) => def(p).rock) ? 'rock' : 'craft';
  v.launchMass = massProps(craft).m;
  v.cost = costOf(craft);
  v.visited = [o.body, o.body + ':space', o.body + ':orbit'];
  for (const p of v.parts) if (def(p).deploys && (def(p).solar || def(p).antenna)) p.dep = 1;
  let i = 0;
  for (const p of v.parts)
    for (let k = 0; k < (def(p).crew ?? 0) && i < (o.crew?.length ?? 0); k++, i++) {
      const n = o.crew![i];
      p.crew.push(n);
      u.crew[n] = { ...u.crew[n], status: 'aboard', vessel: v.id };
    }
  for (const p of v.parts) p.tag = o.id;
  for (const x of v.visited) reach(u, v, x);
  u.vessels.push(v);
  return v;
}
export type { V3 };
export { cross, scale, add };
