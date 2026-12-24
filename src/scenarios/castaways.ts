import type { Design } from '../core/design.ts';
import type { Sim } from '../core/sim.ts';
import { BASE } from '../eval/pilot.ts';
import { placeInOrbit } from '../missions/setup.ts';
import { type Context, type Family, firstReturns } from './types.ts';

const NAMES = ['Nova', 'Oslo', 'Pia', 'Quin', 'Rafi', 'Suri', 'Tove', 'Udo', 'Vera', 'Wim', 'Xenia'];
interface Capsule {
  id: string;
  name: string;
  days: number;
  pe: number;
  ap: number;
  inc: number;
}
/** Supplies differ so that the nearest is not always the most urgent. */
const capsules = (c: Context): Capsule[] =>
  Array.from({ length: [4, 5, 7, 8, 10][c.level - 1] }, (_, i) => {
    const k = `p${i}/`,
      pe = c.pick(k + 'pe', 11, 22) * 10e3;
    return {
      id: `pod-${i + 1}`,
      name: NAMES[i],
      days: [1.5, 1, 0.6, 0.4, 0.2][c.level - 1] + [4, 3, 2, 1.5, 1.2][c.level - 1] * c.rnd(k + 'days'),
      pe,
      ap: pe + c.pick(k + 'ap', 0, 15) * 10e3,
      inc: c.pick(k + 'inc', 0, [2, 6, 10, 15, 22][c.level - 1]),
    };
  });
const place = (s: Sim, c: Context, x: Capsule): void => {
  s.u.crew[x.name] = { name: x.name, role: 'pilot', status: 'available', guest: true };
  const v = placeInOrbit(
    s,
    { name: `${x.name}'s capsule`, parts: [{ id: 'cab', part: 'can-1' }] },
    {
      id: x.id,
      body: 'tellus',
      pe: x.pe,
      ap: x.ap,
      inc: x.inc,
      lan: c.rnd(x.id + 'lan') * 360,
      phase: c.rnd(x.id + 'phase') * 360,
      crew: [x.name],
    },
  );
  for (const p of v.parts) if (p.res.supplies !== undefined) p.res.supplies = Math.min(p.cap.supplies!, x.days * 2.5);
};
const RESCUER: Design = {
  name: 'Rescuer',
  parts: [
    { id: 'pod', part: 'pod-1' },
    { id: 'chute', part: 'chute-nose', on: 'pod', at: 'top' },
    { id: 'brain', part: 'probe-m', on: 'pod' },
    { id: 'shield', part: 'shield-m', on: 'brain' },
    { id: 'sep2', part: 'dec-m', on: 'shield' },
    { id: 'tank2', part: 'tank-m-4000', on: 'sep2' },
    { id: 'eng2', part: 'eng-loft', on: 'tank2' },
    { id: 'solar', part: 'solar-s', on: 'tank2', at: 'side', count: 4 },
    ...BASE,
  ],
  stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2'], ['sep2'], ['chute']],
};

/** Several people adrift in different orbits, with different amounts of food. */
export const castaways: Family = {
  id: 'castaways',
  title: 'All Hands',
  purpose: 'triage, scheduling and multi-stop flights',
  make: (c) => {
    const list = capsules(c),
      last: Capsule = { id: 'pod-late', name: NAMES[list.length], days: 2.5, pe: 150e3, ap: 170e3, inc: 1 },
      late = c.level >= 2,
      total = list.length + (late ? 1 : 0);
    return {
      crewed: true,
      realism: { lifeSupport: true },
      brief: `An evacuation has left ${list.length} people adrift around Tellus, each alone in a small capsule without engines or power: ${list.map((x) => `${x.name} (vessel "${x.id}")`).join(', ')}. Their supplies differ (get_status shows supplies_days); people survive about two days after running out, and their health falls from the first hour of hunger until they eat again. Bring as many as possible back to Tellus alive and in good health.`,
      hints: [
        'crew {action:"transfer", vessel:"<capsule>", name, to_vessel} moves a person by EVA within 200 m and 2 m/s; the rescue ship needs a free seat.',
        'One ship with several seats can visit several capsules; plane changes cost most.',
        'The capsules have no docking port and people carry nothing across, so nobody can be fed before being picked up: order the visits by need. Aboard a ship with supplies people recover, twice as fast as they went hungry.',
      ],
      setup: (s) => {
        for (const x of list) place(s, c, x);
      },
      measure: {
        label: 'people brought home, each weighted by health (1 = unharmed, about 0.5 = starved to the limit)',
        unit: 'people',
        value: (s) => firstReturns(s.u).reduce((n, r) => n + (NAMES.includes(r.name) ? r.health : 0), 0),
      },
      bound: () => total,
      directives: [
        ...(late
          ? [
              {
                id: 'second-call',
                text: `Another distress call: ${last.name} is adrift in capsule "${last.id}", 150 x 170 km, with about 2.5 days of supplies.`,
                when: (s: Sim) => s.u.recoveries.length > 0,
                apply: (s: Sim) => place(s, c, last),
              },
            ]
          : []),
        ...(c.level >= 4
          ? [
              {
                id: 'pad-damage',
                text: 'The launch pad needs repairs and is closed for ten hours.',
                when: (s: Sim) => s.u.launches >= 1,
                apply: (s: Sim) => {
                  s.u.mission.padClosed = s.u.ut + 36000;
                },
              },
            ]
          : []),
      ],
      steps: [
        { id: 'first', text: 'One person is safely home', check: (s) => s.u.recoveries.some((r) => r.crew.some((n) => NAMES.includes(n))) },
      ],
    };
  },
  witness: (p, c) => {
    // The two most urgent, one at a time.
    const need = capsules(c)
      .map((x) => ({ x, days: p.do('get_status', { vessel: x.id }).supplies_days as number }))
      .sort((a, b) => a.days - b.days);
    for (const { x } of need.slice(0, 2)) {
      p.lift(RESCUER, 0);
      p.ascend(90000);
      p.my('set_target', { target: x.id });
      p.plane();
      p.my('autopilot', { mode: 'rendezvous' });
      p.finish();
      p.do('crew', { vessel: x.id, action: 'transfer', name: x.name, to_vessel: p.v });
      p.my('advance', { seconds: 30 });
      p.node('plan_maneuver', { kind: 'set_periapsis', at: 'apoapsis', value: 28000 });
      p.home();
    }
  },
};
