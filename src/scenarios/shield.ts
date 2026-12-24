import { BASE } from '../eval/pilot.ts';
import { conicOf } from '../core/planner.ts';
import { nextEvent, predict } from '../core/predict.ts';
import type { Sim } from '../core/sim.ts';
import { orbitOf } from '../core/telemetry.ts';
import { placeInOrbit } from '../missions/setup.ts';
import type { Family } from './types.ts';

const AIR = 70e3;
/** Value for an asteroid thrown clear of Tellus altogether, km. */
const CLEAR = 1e5;
/** Height of the asteroid's closest approach above the air, km. */
const clearance = (s: Sim): number => {
  const v = s.u.vessels.find((x) => x.parts.some((p) => p.def === 'rock'));
  if (!v || 'rock_hit:tellus' in s.u.flags) return 0;
  const { sys } = s.u,
    above = (pe: number): number => Math.max(0, (pe - sys.bodies.tellus.radius - AIR) / 1000);
  if (v.body !== 'tellus') {
    // While passing a moon, what counts is the orbit of Tellus that follows.
    const next = predict(sys, conicOf(s.u, v), []).find((p) => p.conic.body === 'tellus');
    return next ? above(next.o.pe) : v.body === sys.star ? CLEAR : 0;
  }
  return above(orbitOf(s.u, v).pe);
};

/** An asteroid of unknown mass to be pushed as far aside as possible. */
export const shield: Family = {
  id: 'shield',
  title: 'Wide Berth',
  purpose: 'acting under uncertainty and against the clock',
  make: (c) => {
    const inc = c.pick('inc', 2, 18),
      extra = Math.round(260 * c.rnd('mass')) * 1000,
      ap = c.pick('ap', 30, 44) * 1e6;
    return {
      crewed: false,
      brief: `An asteroid (vessel id "bolide") of unknown mass, somewhere between 160 and 420 tonnes, falls towards Tellus on a long ellipse; its next periapsis lies inside the atmosphere (briefing data periapsis_ut). Raise the periapsis of its orbit as far above the atmosphere as you can. You may hold it with a claw and push, strike it, or both, with as many vehicles as the funds allow.`,
      hints: [
        'The claw docks to the asteroid like a port: set_target bolide with port "rock". Once attached, get_status shows the mass of the whole.',
        'The same push raises periapsis most when given near apoapsis.',
        'A strike transfers twice the momentum of the impactor.',
      ],
      setup: (s) => {
        const v = placeInOrbit(
            s,
            { name: 'Bolide', parts: [{ id: 'rock', part: 'rock' }] },
            { id: 'bolide', body: 'tellus', pe: 22e3, ap, inc, lan: c.rnd('lan') * 360, phase: 105 },
          ),
          r0 = v.r,
          v0 = v.v,
          turn = (p: typeof r0, a: number): typeof r0 => [
            p[0] * Math.cos(a) - p[1] * Math.sin(a),
            p[0] * Math.sin(a) + p[1] * Math.cos(a),
            p[2],
          ];
        // Turn the orbit until no moon lies in the way.
        for (let k = 1; k < 24 && nextEvent(s.u.sys, conicOf(s.u, v), true).type === 'enter'; k++) {
          v.r = turn(r0, k * 0.26);
          v.v = turn(v0, k * 0.26);
        }
        s.touch(v);
        v.parts[0].res.ore = v.parts[0].cap.ore = extra;
        s.u.mission.vars.periapsis_ut = s.u.ut + orbitOf(s.u, v).tPe;
      },
      measure: { label: "height of the asteroid's periapsis above the atmosphere", unit: 'km', ratio: true, value: clearance },
      bound: (w) => 150 * w,
      directives:
        c.level >= 3
          ? [
              {
                id: 'second-vehicle',
                text: 'Contact has been made. Funds for a further vehicle are released.',
                when: (s) => 'docked:bolide' in s.u.flags || s.u.events.some((e) => e.type === 'impact_delivered'),
                funds: -0.8,
                time: c.level >= 4 ? 0.1 : 0,
              },
            ]
          : [],
      steps: [
        {
          id: 'contact',
          text: 'The asteroid has been reached or struck',
          check: (s) => 'docked:bolide' in s.u.flags || s.u.events.some((e) => e.type === 'impact_delivered'),
        },
        { id: 'safe', text: 'Its periapsis is above the atmosphere', check: (s) => clearance(s) > 0 },
      ],
    };
  },
  witness: (p) => {
    p.lift({
      name: 'Shepherd',
      parts: [
        { id: 'brain', part: 'probe-m' },
        { id: 'claw', part: 'claw', on: 'brain', at: 'top' },
        { id: 'wheel', part: 'wheel-m', on: 'brain' },
        { id: 'rtg', part: 'rtg', on: 'brain', at: 'side', angle: 180 },
        { id: 'bat', part: 'bat-s', on: 'brain', at: 'side', count: 2, angle: 60 },
        { id: 'mono', part: 'mono-m', on: 'wheel', fill: 0.6 },
        { id: 'tank2', part: 'tank-m-4000', on: 'mono' },
        { id: 'eng2', part: 'eng-loft', on: 'tank2' },
        { id: 'rcs', part: 'rcs-quad', on: 'tank2', at: 'side', count: 4, angle: 45, offset: 1 },
        { id: 'solar', part: 'solar-s', on: 'tank2', at: 'side', count: 6 },
        { id: 'ant', part: 'ant-s', on: 'brain', at: 'side' },
        ...BASE,
      ],
      stages: [['eng1', 'srb'], ['sideDec'], ['sep1', 'eng2']],
    });
    p.ascend(90000);
    p.my('set_target', { target: 'bolide', port: 'rock' });
    // Early arrival, while the asteroid is still far out, makes the same push worth much more.
    p.my('autopilot', { mode: 'rendezvous', within: Math.round(0.35 * p.do('get_briefing').data.periapsis_ut) });
    p.finish();
    p.my('autopilot', { mode: 'dock' });
    p.docked(6000);
    p.my('set_controls', { attitude: 'prograde' });
    p.until('pointing_error < 3', 20000);
    p.my('set_controls', { throttle: 1 });
    p.until('methalox < 5', 3000);
    p.my('set_controls', { throttle: 0 });
  },
};
