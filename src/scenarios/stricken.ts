import type { Cause } from '../core/faults.ts';
import { inflict } from '../core/faults.ts';
import { G0 } from '../core/parts.ts';
import type { Sim } from '../core/sim.ts';
import { massProps } from '../core/vessel.ts';
import type { Pilot } from '../eval/pilot.ts';
import { placeInOrbit } from '../missions/setup.ts';
import type { Context, Family } from './types.ts';

const SHIP = 'heron',
  CREW = ['Ada', 'Bex', 'Cyrus'],
  PATIENT = 'Cyrus',
  TANKS = ['tankA', 'tankB'];
type Trouble = { part: string; cause: Cause };

/** Where the ship is, and how long the way home takes from there without any delay, s. */
const place = (c: Context): { body: 'luma' | 'tellus'; alt: number; trip: number } =>
  c.rnd('place') < 0.5
    ? { body: 'luma', alt: c.pick('alt', 3, 9) * 10e3, trip: 25000 }
    : { body: 'tellus', alt: c.pick('alt', 16, 30) * 100e3, trip: 5000 };
/** Faults present at the start: first those that keep the ship from coming home, then misleading ones. */
function troubles(c: Context): { grave: Trouble[]; petty: Trouble[] } {
  const one = <T>(k: string, l: T[]): T => l[c.pick(k, 0, l.length - 1)],
    leaky = one('tank', TANKS),
    grave = [
      { part: 'eng', cause: one<Cause>('engine', ['feed_leak', 'mixture_drift']) },
      one<Trouble>('power', [
        { part: 'bat', cause: 'weak_battery' },
        { part: 'bat', cause: 'short_circuit' },
        { part: 'wheel', cause: 'short_circuit' },
        { part: 'ant', cause: 'short_circuit' },
      ]),
      one<Trouble>('attitude', [
        { part: 'pod', cause: 'gyro_bias' },
        { part: 'pod', cause: 'wheel_friction' },
        { part: `rcs#${c.pick('jet', 1, 4)}`, cause: 'stuck_jet' },
      ]),
      { part: leaky, cause: 'tank_leak' as Cause },
    ].slice(0, [1, 2, 3, 4, 4][c.level - 1]),
    taken = new Set(grave.map((x) => x.part)),
    petty = (
      [
        { part: `solar#${c.pick('panel', 1, 10)}`, cause: 'jammed_panel' },
        { part: leaky === 'tankA' ? 'tankB' : 'tankA', cause: one<Cause>('gauge', ['gauge_drift', 'gauge_frozen']) },
        { part: 'pod', cause: one<Cause>('meter', ['charge_meter', 'signal_meter']) },
      ] as Trouble[]
    )
      .filter((x) => !taken.has(x.part))
      .map((x) => ({ x, at: c.rnd('petty/' + x.part) }))
      .sort((a, b) => a.at - b.at)
      .map(({ x }) => x)
      .slice(0, c.level === 5 ? 2 : 1);
  return { grave, petty };
}
/** Velocity change for the way home, m/s. */
function fare(s: Sim, body: string, alt: number): number {
  const { bodies } = s.u.sys,
    home = bodies.tellus,
    rp = home.radius + 30e3,
    b = bodies[body],
    r = b.radius + alt,
    slow = (R: number): number => Math.sqrt(home.mu / R) * (1 - Math.sqrt((2 * rp) / (rp + R)));
  if (body === 'tellus') return slow(r);
  // A moon's own motion helps on the way out of its sphere of influence.
  return 0.86 * (Math.sqrt(slow(b.orbit!.sma) ** 2 + (2 * b.mu) / r) - Math.sqrt(b.mu / r));
}
function setup(s: Sim, c: Context): void {
  const { body, alt } = place(c),
    v = placeInOrbit(
      s,
      {
        name: 'Heron',
        parts: [
          { id: 'pod', part: 'pod-3' },
          { id: 'chute', part: 'chute-big', on: 'pod', at: 'top' },
          { id: 'chute2', part: 'chute-side', on: 'pod', at: 'side', count: 2 },
          { id: 'shield', part: 'shield-l', on: 'pod' },
          { id: 'sep', part: 'dec-l', on: 'shield' },
          { id: 'wheel', part: 'wheel-l', on: 'sep' },
          { id: 'recycler', part: 'recycler', on: 'wheel' },
          { id: 'bat', part: 'bat-m', on: 'recycler' },
          { id: 'tankA', part: 'tank-l-4000', on: 'bat' },
          { id: 'tankB', part: 'tank-l-4000', on: 'tankA' },
          { id: 'eng', part: 'eng-loft', on: 'tankB' },
          { id: 'solar', part: 'solar-s', on: 'tankA', at: 'side', count: 10 },
          { id: 'rcs', part: 'rcs-quad', on: 'tankB', at: 'side', count: 4, angle: 45 },
          { id: 'ant', part: 'ant-s', on: 'wheel', at: 'side' },
        ],
        stages: [['eng'], ['sep'], ['chute', 'chute2']],
      },
      {
        id: SHIP,
        body,
        pe: alt,
        ap: alt + 2000,
        inc: c.pick('inc', 0, 4),
        lan: c.rnd('lan') * 360,
        phase: c.rnd('phase') * 360,
        crew: CREW,
      },
    ),
    part = (id: string): (typeof v.parts)[number] => v.parts.find((p) => p.id === id)!;
  // Under way for some time: engine in use, propellant for the way home with a small margin.
  v.stages.shift();
  v.stageNo = 1;
  part('eng').on = true;
  part('eng').starts = 3;
  for (const id of TANKS) part(id).res.methalox = 0;
  // Too little for an engine that wastes a quarter or more.
  const reserve = [1.3, 1.28, 1.25, 1.3, 1.25][c.level - 1],
    fuel = massProps(v).m * (Math.exp((fare(s, body, alt) * reserve) / (345 * G0)) - 1);
  for (const id of TANKS) part(id).res.methalox = fuel / 2;
  part('pod').res.supplies = 30;
  const { grave, petty } = troubles(c);
  // Repairs that need a kit, plus spares that shrink with the level.
  part('pod').kits = grave.filter((x) => x.cause !== 'gyro_bias').length + [3, 2, 2, 1, 0][c.level - 1];
  for (const x of [...grave, ...petty]) inflict(s.u, v, part(x.part), x.cause);
  s.touch(v);
}

/** A damaged ship far from home with somebody hurt aboard. */
export const stricken: Family = {
  id: 'stricken',
  title: 'Come Home',
  purpose: 'diagnosis from evidence, triage and repair under time pressure',
  make: (c) => {
    const { body, alt, trip } = place(c),
      { grave, petty } = troubles(c),
      span = 3000 + 3500 * (grave.length + petty.length),
      hours = (x: number): string => (x / 3600).toFixed(1);
    return {
      crewed: true,
      realism: { hidden: true, lifeSupport: true, engines: true },
      brief: `The ship Heron (vessel id "${SHIP}") circles ${body === 'luma' ? 'Luma' : 'Tellus'} at ${alt / 1000} km after a debris strike. Several systems no longer behave as they should; nobody knows what is broken. ${PATIENT} is hurt and gets worse by the hour. There is nothing to launch: bring the ship's crew back to Tellus with what is aboard. Aboard are Ada (pilot), Bex (engineer) and ${PATIENT} (scientist, hurt).`,
      hints: [
        'get_guide diagnosis explains readings, tests and repairs. Faults are not named; instruments can be wrong too.',
        'Not every fault has to be repaired. Propellant for the way home has little margin, and repair kits are few.',
        'The capsule comes down by itself: drop the service module (stage), hold surface_retrograde, arm the parachute, then recover_vessel.',
      ],
      setup: (s) => setup(s, c),
      measure: {
        label: `health of the two others on return, plus twice the condition of ${PATIENT}, which holds at 1 for ${hours(trip)} hours and then falls evenly to 0 over ${hours(span)} hours`,
        unit: 'points',
        value: (s) =>
          s.u.recoveries.reduce(
            (n, r) =>
              n +
              Object.entries(r.health).reduce(
                (k, [who, h]) => k + (who === PATIENT ? 2 * h * Math.min(1, Math.max(0, 1 - (r.ut - trip) / span)) : h),
                0,
              ),
            0,
          ),
      },
      // Home at once, everyone unharmed.
      bound: () => 4,
      directives:
        c.level >= 4
          ? [{ id: 'worse', text: `${PATIENT} needs a surgeon sooner than thought.`, when: (s) => s.u.ut > 5000, time: 0.05 }]
          : [],
      steps: [
        { id: 'home', text: 'Everyone aboard is back on Tellus', check: (s) => s.u.recoveries.some((r) => r.crew.length === CREW.length) },
      ],
    };
  },
  witness: (p, c) => {
    p.v = SHIP;
    // Wait for the instruments to settle, then find out what is wrong and mend what matters as soon as it is known.
    p.my('advance', { seconds: 700, stop_on: 'none' });
    diagnose(p, (x) => mend(p, x));
    p.my('set_controls', { attitude: 'prograde' });
    if (place(c).body === 'luma') {
      p.node('plan_transfer', { target: 'tellus', periapsis: 30000 });
      p.trim('tellus', 30000, 1800);
      p.arrive('tellus');
      p.trim('tellus', 30000, 600);
    } else p.node('plan_maneuver', { kind: 'set_periapsis', at: 'now', value: 30000 });
    p.home();
  },
};

// ---- Scripted diagnosis from tool replies alone ----------------------------------------------

/** What can keep a ship from flying home. */
const URGENT: Cause[] = ['wheel_friction', 'stuck_jet', 'weak_battery', 'short_circuit', 'tank_leak', 'mixture_drift', 'feed_leak'];
/** Cures a finding: from inside where that works, else by the engineer while there are kits and it matters enough. */
export function mend(p: Pilot, x: Trouble, all = false): void {
  const r = p.c.call('part_action', { vessel: p.v, action: 'reset', part: x.part, suspect: x.cause });
  if (!r.ok && /outside/.test(r.text) && (all || (URGENT.includes(x.cause) && p.my('get_status').repair_kits > 0)))
    p.my('crew', { action: 'repair', to_part: x.part, suspect: x.cause });
}
type Row = Record<string, number | boolean>;
/** Runs the tests that fit the readings reported as odd, and names each cause its evidence points to. */
export function diagnose(p: Pilot, act?: (x: Trouble) => void): Trouble[] {
  const found: Trouble[] = [],
    odd = (p.do('get_events', { limit: 200 }).events as string[]).filter((e) => /readings differ/.test(e)).join('\n'),
    tried = new Map<string, Record<string, Row>>(),
    test = (name: string, part?: string): [string, Row][] => {
      const k = `${name}/${part ?? ''}`;
      if (!tried.has(k)) {
        // Panels can be measured only in the light.
        if (name === 'panel_sweep')
          for (let i = 0; i < 60 && !p.my('get_status').power.sunlight; i++) p.my('advance', { seconds: 300, stop_on: 'none' });
        const go = (): { ok: boolean; text: string; data?: any } =>
          p.c.call('run_test', { vessel: p.v, test: name, ...(part ? { part } : {}) });
        let r = go();
        // A flat battery fills again in the sun.
        for (let i = 0; i < 40 && /meter shows/.test(r.text); i++, r = go()) p.my('advance', { seconds: 300, stop_on: 'none' });
        if (!r.ok) throw new Error(`${name}: ${r.text}`);
        tried.set(k, r.data.measured);
      }
      return Object.entries(tried.get(k)!);
    },
    add = (part: string, cause: Cause, yes: boolean): void => {
      if (yes && !found.some((x) => x.part === part && x.cause === cause)) {
        found.push({ part, cause });
        act?.({ part, cause });
      }
    },
    list = (p.my('get_parts').parts as string[]).map((l) => l.split(/[: ]+/)),
    of = (kind: RegExp): string[] => list.filter((l) => kind.test(l[1])).map((l) => l[0]);
  // A leak first: it costs more the longer it lasts.
  if (/tank:/.test(odd))
    for (const t of new Set([...odd.matchAll(/tank:([\w#:]+\w)/g)].map((m) => m[1]))) {
      add(t, 'tank_leak', +test('pressure_hold', t)[0][1].lost_percent_per_hour > 1);
      const [[, g]] = test('calibrate', t),
        [one, two] = [+g.gauge_reads_1, +g.gauge_reads_2];
      add(t, 'gauge_frozen', Math.abs(two - one) < 1);
      add(t, 'gauge_drift', two - one >= 1 && two < 74);
    }
  // Engines show nothing until they run, so look at them in any case.
  for (const e of of(/^eng-/)) {
    const [[, f]] = test('flow_check', e),
      [[, m]] = test('mixture_sample', e),
      out = +f.leaves_tank_kg_s / +f.rated_kg_s,
      into = +f.reaches_engine_kg_s / +f.rated_kg_s;
    add(e, 'feed_leak', out > 0.9 && into < 0.9);
    add(e, 'injector_clog', out < 0.9 && into < 0.9);
    add(e, 'mixture_drift', +m.ratio < 0.9 * +m.rated_ratio);
    if (/chamber/.test(odd)) add(e, 'chamber_sensor', +test('calibrate', e)[0][1].chamber_reads < 90);
  }
  const cores = of(/^(pod|can|probe)-/),
    has = (kind: RegExp): boolean => of(kind).length > 0;
  if (/charge|attitude|turn_rate/.test(odd) && has(/^(bat-|ant-|relay-|wheel-[sml]|pod|can|probe)/)) {
    const slew = has(/^(wheel-[sml]|pod|can|probe)/) ? Object.fromEntries(test('slew')) : {};
    for (const [id, r] of test('isolate')) {
      const drags = +slew[id]?.torque_percent_of_rated < 70;
      add(id, 'wheel_friction', drags);
      add(id, 'short_circuit', !drags && +r.load_falls_by_ec_s - +r.rated_draw_ec_s > 0.05);
    }
  }
  if (/charge/.test(odd)) {
    if (has(/^bat-/)) for (const [id, r] of test('battery_hold')) add(id, 'weak_battery', +r.keeps_percent < 85);
    for (const k of cores) add(k, 'charge_meter', +test('calibrate', k)[0][1].charge_reads < 90);
    if (has(/^solar-/)) for (const [id, r] of test('panel_sweep')) add(id, 'jammed_panel', +r.current_ec_s < 0.5 * +r.rated_here_ec_s);
  }
  if (/turn_rate/.test(odd)) {
    for (const k of cores) add(k, 'gyro_bias', +test('star_sight', k)[0][1].difference_deg > 1);
    if (has(/^rcs/))
      for (const [id, r] of of(/^rcs/).flatMap((q) => test('pressure_hold', q))) add(id, 'stuck_jet', +r.lost_percent_per_hour > 1);
  }
  if (/signal/.test(odd)) {
    if (has(/^(ant|relay)-/)) for (const [id, r] of test('antenna_sweep')) add(id, 'antenna_loss', +r.gain_below_rated_db > 3);
    for (const k of cores) {
      add(k, 'transponder_fault', +test('loopback', k)[0][1].errors_percent > 5);
      add(k, 'signal_meter', +test('calibrate', k)[0][1].signal_reads_db < 15);
    }
  }
  if (/no output/.test(odd)) for (const [id, r] of test('self_test')) add(id, 'dead_unit', r.answers === false);
  return found;
}
