import type { Pilot } from '../eval/pilot.ts';
import type { Sim } from '../core/sim.ts';
import type { Context, Family } from './types.ts';

const TARGETS = ['tellus', 'luma', 'pip', 'rusk', 'veil'] as const;
/** How much the sponsors value results from each body. */
const interest = (c: Context): Record<string, number> => {
  const w = Object.fromEntries(TARGETS.map((b) => [b, [0.5, 1, 1.5, 2, 3][c.pick('w/' + b, 0, 4)]]));
  w.tellus = 0.25;
  return w;
};
const after = (c: Context): Record<string, number> => {
  const w = interest(c);
  return { ...w, luma: w.pip, pip: w.luma };
};
const best = (w: Record<string, number>): 'luma' | 'pip' => (w.pip > w.luma ? 'pip' : 'luma');

/** Valuable measurements under a limit on launch mass. */
export const prospector: Family = {
  id: 'prospector',
  title: 'Where to Look',
  purpose: 'choosing among destinations, instruments and mass budgets',
  make: (c) => {
    const w = interest(c),
      swapped = after(c),
      list = (x: Record<string, number>): string => TARGETS.map((b) => `${b} ${x[b]}`).join(', ');
    return {
      crewed: false,
      massLimit: 90000,
      brief: `Gather science for sponsors who care more about some places than others. Each point of science is multiplied by the weight of the body it comes from: ${list(w)}; other bodies count 1. Launch vehicles may weigh at most 90000 kg on the pad. Collect as much weighted science as you can before the deadline.`,
      hints: [
        'get_guide science lists experiments, situations and transmission losses; the same result is worth less each time.',
        'Landing opens more experiments than orbiting. One vehicle can serve several places.',
        'Weights and flight times together decide where to go.',
      ],
      measure: {
        label: 'science weighted by body',
        unit: 'points',
        ratio: true,
        value: (s) => {
          const u = s.u,
            change = u.mission.issued?.find((x) => x.id === 'new-interest')?.ut ?? Infinity,
            names = Object.fromEntries(Object.values(u.sys.bodies).map((b) => [b.name, b.id]));
          return u.science.log.reduce((n, l) => {
            const id = Object.entries(names).find(([name]) => l.title.includes(`, ${name} `))?.[1] ?? '';
            return n + l.value * ((l.ut > change ? swapped : w)[id] ?? 1);
          }, 0);
        },
      },
      bound: (x) => 25 * x,
      directives: [
        ...(c.level >= 2 && w.luma !== w.pip
          ? [
              {
                id: 'new-interest',
                text: `The sponsors have changed their minds. Weights for results from now on: ${list(swapped)}; others 1.`,
                when: (s: Sim) => s.u.science.log.some((l) => !l.title.includes(', Tellus ')),
              },
            ]
          : []),
        ...(c.level >= 3
          ? [
              {
                id: 'budget-cut',
                text: 'A sponsor has withdrawn.',
                when: (s: Sim) => s.u.launches >= 1,
                funds: 0.15,
                time: c.level >= 4 ? 0.1 : 0,
              },
            ]
          : []),
      ],
      steps: [
        { id: 'away', text: 'First results from beyond Tellus', check: (s) => s.u.science.log.some((l) => !l.title.includes(', Tellus ')) },
      ],
    };
  },
  witness: (p, c) => survey(p, best(interest(c))),
};
/** Orbits a moon, lands at its gentlest spot in view of Tellus and reports from both places. */
function survey(p: Pilot, moon: 'luma' | 'pip'): void {
  p.lift('Prospector');
  p.ascend(90000);
  p.node('plan_transfer', { target: moon, periapsis: 25000 });
  p.trim(moon, 25000, 3600);
  p.arrive(moon);
  p.trim(moon, 25000, 600);
  p.node('plan_maneuver', { kind: 'circularize', at: 'periapsis' });
  p.report();
  const face = p.do('get_body', { body: moon }).longitude_facing_parent ?? 0,
    site = p.do('get_body', { body: moon, latitude: 0, longitude: face, range: 5 }).terrain.gentlest_sites[0];
  p.my('autopilot', { mode: 'land', latitude: site.latitude, longitude: site.longitude });
  p.finish(60000);
  p.report();
}
