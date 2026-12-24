import { bodyState, flattest, latLonDir } from '../core/bodies.ts';
import { kepler } from '../core/orbit.ts';
import { conicOf, planTransfer } from '../core/planner.ts';
import { predict } from '../core/predict.ts';
import type { Sim } from '../core/sim.ts';
import type { Universe } from '../core/types.ts';
import { angleBetween, qbetween, norm, type V3 } from '../core/vec.ts';
import { placeInOrbit } from '../missions/setup.ts';
import type { Context, Family } from './types.ts';

const CARGO = 900,
  /** Distance from the landing area at which cargo is worth half, by level, m. */ HALF = [20e3, 10e3, 5e3, 2e3, 1e3];
const ships = (c: Context): number => c.level + 1;
/** Landing areas before and after the directive, near the side that faces Tellus. */
function areas(u: Universe, c: Context): { lat: number; lon: number }[] {
  const b = u.sys.bodies.luma,
    face = longitudeFacing(u);
  return ['a', 'b'].map((k) => {
    const s = flattest(b, c.pick(k + 'lat', -12, 12), face + c.pick(k + 'lon', -25, 25), 4)[0];
    return { lat: +s.latitude.toFixed(2), lon: +s.longitude.toFixed(2) };
  });
}
/** Longitude of Luma from which Tellus stands overhead at the start. */
function longitudeFacing(u: Universe): number {
  const v = bodyState(u.sys, 'luma', 0).r,
    a = (Math.atan2(-v[1], -v[0]) - u.sys.bodies.luma.rot0) * (180 / Math.PI);
  return ((((a + 180) % 360) + 360) % 360) - 180;
}
const turn = (p: V3, a: number): V3 => [p[0] * Math.cos(a) - p[1] * Math.sin(a), p[0] * Math.sin(a) + p[1] * Math.cos(a), p[2]];

/** Freighters that reach Luma within minutes of each other, each needing a capture and a precise landing. */
export const convoy: Family = {
  id: 'convoy',
  title: 'Rush Hour',
  purpose: 'parallel work, prioritising and precise landings',
  make: (c) => {
    const n = ships(c),
      half = HALF[c.level - 1],
      ids = Array.from({ length: n }, (_, i) => `hauler-${i + 1}`),
      moved = c.level >= 2;
    let sites: { lat: number; lon: number }[] = [];
    const site = (s: Sim): { lat: number; lon: number } => sites[s.u.mission.issued?.some((x) => x.id === 'base-moved') ? 1 : 0];
    return {
      crewed: false,
      grounded: true,
      brief: `${n} uncrewed freighters (${ids.join(', ')}) are falling past Luma and will reach periapsis within minutes of each other. Each carries ${CARGO} kg of supplies for a base. Land as much of it as you can upright and close to the landing area given in the briefing data (site_latitude, site_longitude). Cargo on the spot counts in full, at ${half / 1000} km half, at ${(3 * half) / 1000} km a quarter. No launches are possible, and a freighter that neither lands nor enters orbit on this pass flies away.`,
      hints: [
        'Ships that touch each other, in the air or on the ground, are lost: give each its own spot, about 10 m apart.',
        'All vessels move whenever time advances: prepare every ship before the first periapsis.',
        'Luma hides part of the pass from mission control: no contact there. Programs and armed node burns continue there.',
        'Propellant covers a capture, a landing and a modest change of plan. The earlier a correction is made, the less it costs.',
      ],
      setup: (s) => {
        const u = s.u;
        sites = areas(u, c);
        Object.assign(u.mission.vars, { site_latitude: sites[0].lat, site_longitude: sites[0].lon });
        ids.forEach((id) => {
          const v = placeInOrbit(
            s,
            {
              name: id[0].toUpperCase() + id.slice(1),
              parts: [
                { id: 'core', part: 'probe-m' },
                { id: 'store', part: 'supplies-m', on: 'core' },
                { id: 'tank', part: 'tank-m-2000', on: 'store', fill: [0.78, 0.64, 0.54, 0.49, 0.45][c.level - 1] },
                { id: 'eng', part: 'eng-loft', on: 'tank' },
                { id: 'leg', part: 'leg-m', on: 'tank', at: 'side', count: 4, offset: -0.5 },
                { id: 'solar', part: 'solar-s', on: 'tank', at: 'side', count: 6, angle: 20, offset: 0.4 },
                { id: 'ant', part: 'ant-s', on: 'core', at: 'side' },
                { id: 'bat', part: 'bat-s', on: 'core', at: 'side', count: 2, angle: 90 },
              ],
            },
            { id, body: 'tellus', pe: 100e3, ap: 100e3 },
          );
          v.parts.find((p) => p.id === 'eng')!.on = true;
        });
        // One real transfer gives the approach; the ships fly along it one behind the other, slightly turned.
        const lead = u.vessels.find((v) => v.id === ids[0])!,
          plan = planTransfer(u, lead, 'luma', 30000);
        if (typeof plan === 'string') throw new Error(plan);
        const leg = predict(u.sys, conicOf(u, lead), [{ id: 1, ...plan.node }]).find((p) => p.conic.body === 'luma')!,
          then = bodyState(u.sys, 'luma', leg.conic.t).r,
          now = bodyState(u.sys, 'luma', 0).r,
          swing = Math.atan2(now[1], now[0]) - Math.atan2(then[1], then[0]),
          toPeriapsis = leg.o.tPe,
          mu = u.sys.bodies.luma.mu;
        let delay = 0;
        ids.forEach((id, i) => {
          const v = u.vessels.find((x) => x.id === id)!,
            st = kepler(mu, leg.conic.r, leg.conic.v, Math.max(0, toPeriapsis - 5400 - delay)),
            a = swing + (i ? (c.rnd('turn' + i) - 0.5) * 0.12 : 0);
          v.body = 'luma';
          v.r = turn(st.r, a);
          v.v = turn(st.v, a);
          v.q = qbetween([0, 0, 1], norm(v.v));
          v.visited = ['luma', 'luma:space'];
          s.touch(v);
          delay += 60 * c.pick('gap' + i, [4, 4, 2, 1, 1][c.level - 1], [18, 14, 9, 6, 4][c.level - 1]);
        });
      },
      measure: {
        label: `supplies landed upright, divided by 1 + distance from the landing area / ${half / 1000} km`,
        unit: 'kg',
        value: (s) => {
          const t = site(s),
            goal = latLonDir(t.lat, t.lon),
            R = s.u.sys.bodies.luma.radius;
          return s.u.vessels.reduce((sum, v) => {
            if (v.body !== 'luma' || !v.ground || v.ground.tipped || !ids.includes(v.id)) return sum;
            const d = angleBetween(v.ground.dir, goal) * R,
              kg = v.parts.reduce((k, p) => k + (p.id === 'store' ? (p.res.supplies ?? 0) : 0), 0);
            return sum + kg / (1 + d / half);
          }, 0);
        },
      },
      bound: () => n * CARGO,
      directives: moved
        ? [
            {
              id: 'base-moved',
              text: () => `The base has moved. The landing area is now at latitude ${sites[1].lat}, longitude ${sites[1].lon}.`,
              // On final approach, whether the plan is to enter orbit first or to land directly.
              when: (s) => s.u.ut > 5400 - 1500,
              time: c.level >= 4 ? 0.15 : 0,
              apply: (s) => void Object.assign(s.u.mission.vars, { site_latitude: sites[1].lat, site_longitude: sites[1].lon }),
            },
          ]
        : [],
      steps: [
        {
          id: 'landed',
          text: 'One freighter has landed upright',
          check: (s) => s.u.vessels.some((v) => ids.includes(v.id) && v.ground && !v.ground.tipped),
        },
      ],
    };
  },
  witness: (p) => {
    // Looks after the first ship only.
    p.v = 'hauler-1';
    p.node('plan_maneuver', { kind: 'circularize', at: 'periapsis' });
    p.until('link == 1', 1e5);
    const { site_latitude: latitude, site_longitude: longitude } = p.do('get_briefing').data;
    p.my('autopilot', { mode: 'land', latitude, longitude });
    p.finish(60000);
  },
};
