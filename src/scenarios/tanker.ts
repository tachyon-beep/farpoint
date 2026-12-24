import { dockWith, freighter } from '../eval/pilot.ts';
import { placeInOrbit } from '../missions/setup.ts';
import { type Family, SLACK } from './types.ts';

const TANKS = 4,
  CAPACITY = TANKS * 8000;

/** As much propellant as possible in an orbital depot, for a fixed sum. */
export const tanker: Family = {
  id: 'tanker',
  title: 'Fuel Run',
  purpose: 'vehicle optimisation, reuse and cost per kilogram',
  make: (c) => {
    const height = c.pick('height', 13, 26) * 10e3,
      inc = c.level > 1 ? c.pick('inc', 0, 6) : 0;
    return {
      crewed: false,
      brief: `An empty propellant depot (vessel id "depot", docking port "port", size M) circles Tellus at ${height / 1000} km, inclination ${inc} degrees. Put as much methalox as you can into its own tanks (bulk1 to bulk${TANKS}, ${CAPACITY} kg in total) before the deadline, with the funds you have. Any number of flights is allowed. Propellant counts only once it is in the depot's own tanks.`,
      hints: [
        'transfer_resource {resource:"methalox", from, to, amount} moves propellant between docked parts; without "to" part names it needs each tank named.',
        'What counts is kilograms delivered per fund spent: size the vehicle for that, and consider recovering stages or capsules.',
        'Unlaunched propellant is cheap, structure and engines are not.',
      ],
      setup: (s) => {
        placeInOrbit(
          s,
          {
            name: 'Depot',
            parts: [
              { id: 'core', part: 'probe-m' },
              { id: 'port', part: 'dock-m', on: 'core', at: 'top' },
              ...Array.from({ length: TANKS }, (_, i) => ({
                id: `bulk${i + 1}`,
                part: 'tank-l-8000',
                on: i ? `bulk${i}` : 'core',
                fill: 0,
              })),
              { id: 'panel', part: 'solar-m', on: 'bulk1', at: 'side', count: 4 },
              { id: 'ant', part: 'ant-s', on: 'core', at: 'side' },
            ],
          },
          { id: 'depot', body: 'tellus', pe: height - 1000, ap: height + 1000, inc, lan: c.rnd('lan') * 360, phase: c.rnd('phase') * 360 },
        );
      },
      measure: {
        label: "methalox in the depot's own tanks",
        unit: 'kg',
        ratio: true,
        value: (s) =>
          s.u.vessels.reduce(
            (n, v) => n + v.parts.reduce((k, p) => k + (p.tag === 'depot' && p.def === 'tank-l-8000' ? (p.res.methalox ?? 0) : 0), 0),
            0,
          ),
      },
      // Ten times the reference's economy, applied to all the funds allowed.
      bound: (w) => Math.min(CAPACITY, w * 10 * SLACK[c.level - 1]),
      directives:
        c.level >= 2
          ? [
              {
                id: 'budget-cut',
                text: 'The depot programme has lost part of its funding.',
                when: (s) => 'docked:depot' in s.u.flags,
                funds: 0.15,
                time: c.level >= 4 ? 0.15 : 0,
              },
            ]
          : [],
      steps: [{ id: 'dock', text: 'A tanker has docked with the depot', check: (s) => 'docked:depot' in s.u.flags }],
    };
  },
  witness: (p) => {
    p.lift(freighter('Tanker', [{ id: 'cargo', part: 'tank-m-2000', on: 'brain', fill: 0.6 }], 'cargo'));
    p.ascend(90000);
    p.my('set_target', { target: 'depot' });
    p.plane();
    dockWith(p, 'depot');
    const bulk = p.has('depot:bulk1') ? 'depot:bulk1' : 'bulk1';
    p.my('transfer_resource', { resource: 'methalox', from: 'cargo', to: bulk });
    const spare = p.fuel('tank2') - 20;
    if (spare > 1) p.my('transfer_resource', { resource: 'methalox', from: 'tank2', to: bulk, amount: spare });
  },
};
