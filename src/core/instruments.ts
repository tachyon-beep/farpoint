import { air } from './bodies.ts';
import { sunDir } from './environment.ts';
import {
  type Cause,
  chamberError,
  engineEffect,
  gainLoss,
  gaugeError,
  grip,
  gyroError,
  has,
  holds,
  kindOf,
  leakRate,
  jetLoss,
  meterError,
  parasite,
  signalError,
  silent,
  tilt,
} from './faults.ts';
import { powerRates, linkMargin } from './operations.ts';
import { G0 } from './parts.ts';
import { hash01 } from './rng.ts';
import { altitude, bodyOf, noseOf, pitchHeading } from './telemetry.ts';
import type { Universe, Vessel, VPart } from './types.ts';
import { angleBetween, DEG, len, qmul, qrot, type Quat, type V3 } from './vec.ts';
import { type Burn, burns, capacity, def, ispAt, total } from './vessel.ts';

// ---- The vessel as its instruments show it -------------------------------------------------

/** Indicated copy by parts list, which is replaced whenever a state is restored. */
const copies = new WeakMap<VPart[], Vessel>(),
  origin = new WeakMap<Vessel, Vessel>();
/** The real vessel behind an indicated copy. For quantities measured directly, never for replies. */
export const actual = (v: Vessel): Vessel => origin.get(v) ?? v;

/**
 * The vessel as instruments and the flight computer know it: indicated contents and attitude, and undiagnosed parts
 * taken for healthy. Every reading and estimate given to callers, programs and autopilots is computed from it.
 * Healthy vessels are returned as they are. Never change the result; it is shared until the next call.
 */
export function shown(v: Vessel): Vessel {
  if (origin.has(v) || !v.parts.some((p) => p.ail)) return v;
  let w = copies.get(v.parts);
  if (w && w.rev === v.rev) {
    Object.assign(w, v, { parts: w.parts });
    v.parts.forEach((p, i) => Object.assign(w!.parts[i], p));
  } else copies.set(v.parts, (w = { ...v, parts: v.parts.map((p) => ({ ...p })) }));
  origin.set(w, v);
  w.q = attitudeOf(v);
  const charge = meterError(v);
  for (const p of w.parts) {
    const a = p.ail;
    if (charge < 1 && p.res.ec) p.res = { ...p.res, ec: p.res.ec * charge };
    if (!a) continue;
    if (a.cause === 'gauge_frozen') p.res = { ...p.res, methalox: a.mark! };
    else if (a.cause === 'gauge_drift') p.res = { ...p.res, methalox: p.res.methalox! * gaugeError(a) };
    if (a.found) p.fault ??= a.cause;
    if (!a.found || kindOf(a.cause).sensor) p.ail = undefined;
  }
  return w;
}
/** Indicated attitude. */
export function attitudeOf(v: Vessel): Quat {
  if (origin.has(v)) return v.q;
  const e = gyroError(v);
  return e ? qmul(v.q, e) : v.q;
}
/** Indicated direction of the nose. */
export const sight = (v: Vessel): V3 => qrot(attitudeOf(v), [0, 0, 1]);

const firing = (u: Universe, v: Vessel): Burn[] => burns(v, v.throttle, air(bodyOf(u, v), altitude(u, v)).p / 101325);
/** Thrust computed from the chamber pressure sensors, N. */
export const thrustRead = (u: Universe, v: Vessel): number =>
  firing(u, actual(v)).reduce((s, b) => s + b.thrust * b.e.dir * chamberError(b.e), 0);

// ---- Channels ----------------------------------------------------------------------------

interface Channel {
  text: string;
  /** Parts that have this channel, read as name:part. */ of?: (p: VPart) => boolean;
  read: (u: Universe, v: Vessel, p: VPart) => number;
}
const isEngine = (p: VPart): boolean => !!def(p).engine;
const burnOf = (u: Universe, v: Vessel, p: VPart): Burn | undefined => firing(u, v).find((b) => b.e === p);
/** Telemetry channels. `read` gets the real vessel and includes the error of the instrument concerned. */
export const CHANNELS: Record<string, Channel> = {
  throttle: { text: 'commanded, %', read: (_, v) => 100 * v.throttle },
  thrust: { text: 'N, worked out from chamber pressure', read: thrustRead },
  acceleration: {
    text: 'felt load from the accelerometer, m/s2',
    read: (u, v) => {
      // The load of the last step has passed once nothing pushes any more.
      const pushed = firing(u, v).length > 0 || altitude(u, v) < (bodyOf(u, v).atm?.height ?? 0);
      return pushed ? (v.g ?? 0) * G0 : 0;
    },
  },
  chamber: {
    text: 'chamber pressure, % of full',
    of: isEngine,
    read: (u, v, p) => {
      const b = burnOf(u, v, p),
        atm = air(bodyOf(u, v), altitude(u, v)).p / 101325;
      return b ? ((100 * b.thrust * b.d.engine!.ispVac) / (b.d.engine!.thrust * ispAt(b.d, atm))) * chamberError(p) : 0;
    },
  },
  flow: {
    text: 'propellant entering the engine, kg/s',
    of: isEngine,
    read: (u, v, p) => (burnOf(u, v, p)?.mdot ?? 0) * (has(p, 'feed_leak') ? engineEffect(p.ail!).push : 1),
  },
  engine_temp: { text: 'K', of: isEngine, read: (_, _v, p) => p.temp },
  tank: {
    text: 'gauge, kg of methalox',
    of: (p) => !!p.cap.methalox,
    read: (_, v, p) => shown(v).parts[v.parts.indexOf(p)].res.methalox ?? 0,
  },
  mono: { text: 'kg aboard', read: (_, v) => total(v, 'mono') },
  charge: { text: 'battery meter, %', read: (_, v) => (100 * total(shown(v), 'ec')) / (capacity(v, 'ec') || 1) },
  solar_input: { text: 'current from panels and generators, ec/s', read: (u, v) => powerRates(u, v).gen },
  load: { text: 'current drawn from the bus, ec/s', read: (u, v) => powerRates(u, v).use },
  pitch: { text: 'indicated, deg', read: (_, v) => pitchHeading(v.r, sight(v)).pitch },
  heading: { text: 'indicated, deg', read: (_, v) => pitchHeading(v.r, sight(v)).heading },
  turn_rate: { text: 'deg/s', read: (_, v) => len(v.w) / DEG },
  sun_angle: {
    text: 'deg between nose and star, from a separate optical sensor',
    read: (u, v) => angleBetween(noseOf(v), sunDir(u, v)) / DEG,
  },
  signal: {
    text: 'margin of the radio link to Tellus, dB, ignoring bodies in the way; negative is too weak',
    read: (u, v) => (silent(v, u.ut) ? Math.min(-30, linkMargin(u, v)) : linkMargin(u, v)) + signalError(v),
  },
};
/** Names of the channels a vessel has. */
export const channelsOf = (v: Vessel): string[] =>
  Object.entries(CHANNELS).flatMap(([k, c]) => (c.of ? v.parts.filter(c.of).map((p) => `${k}:${p.id}`) : [k]));
export function readAll(u: Universe, v: Vessel): Record<string, number> {
  const x = actual(v),
    out: Record<string, number> = {};
  for (const [k, c] of Object.entries(CHANNELS))
    if (c.of) for (const p of x.parts.filter(c.of)) out[`${k}:${p.id}`] = c.read(u, x, p);
    else out[k] = c.read(u, x, x.parts[0]);
  return out;
}
/** Readings that a fault makes deviate, as announced when it shows. */
export const AFFECTED: Record<ReturnType<typeof kindOf>['symptom'], (p: VPart) => string> = {
  thrust: (p) => `chamber:${p.id}, thrust`,
  propellant: (p) => `tank:${p.id}`,
  charge: () => 'charge, solar_input, load',
  attitude: () => 'pitch, heading, turn_rate, load',
  signal: () => 'signal',
  unit: (p) => `no output from ${p.id}`,
};

// ---- Tests ---------------------------------------------------------------------------------

export interface Test {
  desc: string;
  /** Seconds and charge per part. */ time: number;
  ec: number;
  fits: (p: VPart) => boolean;
  /** Evidence as numbers to compare; never a conclusion. */
  run: (u: Universe, v: Vessel, p: VPart) => Record<string, number | string | boolean>;
  /** Why it cannot be done now. */ bar?: (u: Universe, v: Vessel) => string | null;
}
const fits =
  (...c: Cause[]): Test['fits'] =>
  (p) =>
    c.some((x) => kindOf(x).fits(def(p)));
/** Scatter of a measurement, up to 2% either way. */
const near = (u: Universe, p: VPart, what: string, x: number): number =>
  x * (0.98 + 0.04 * hash01(u.sys.seed, `test/${p.key ?? p.id}/${what}`));
const flying = (_: Universe, v: Vessel): string | null => (v.ground ? 'the vessel is on the ground' : null);
const working = (p: VPart, dead: Cause): boolean => !p.fault && !has(p, dead);

/** Procedures offered by run_test. */
export const TESTS: Record<string, Test> = {
  flow_check: {
    desc: 'circulate propellant through a cold engine and compare what leaves the tank with what reaches the engine',
    time: 120,
    ec: 3,
    fits: fits('feed_leak'),
    run: (u, v, p) => {
      const e = def(p).engine!,
        rated = e.thrust / (e.ispVac * G0),
        fx = p.ail ? engineEffect(p.ail) : { push: 1, flow: 1 },
        wet = total(v, e.fuel) > 1 ? 1 : 0;
      return {
        rated_kg_s: rated,
        leaves_tank_kg_s: near(u, p, 'out', rated * fx.flow * wet),
        reaches_engine_kg_s: near(u, p, 'in', rated * wet * (has(p, 'feed_leak') ? fx.push : fx.flow)),
      };
    },
  },
  mixture_sample: {
    desc: 'burn a trace of propellant in the igniter and measure the oxidiser to fuel ratio',
    time: 300,
    ec: 10,
    fits: fits('mixture_drift'),
    run: (u, _, p) => ({ rated_ratio: 3.6, ratio: near(u, p, 'mix', 3.6 * (has(p, 'mixture_drift') ? engineEffect(p.ail!).push : 1)) }),
  },
  calibrate: {
    desc: 'apply known references to the sensors of a part: chamber pressure of an engine, gauge of a tank, charge and signal meters of a command part',
    time: 300,
    ec: 5,
    fits: fits('chamber_sensor', 'gauge_drift', 'charge_meter'),
    run: (u, _, p): Record<string, number> => {
      const d = def(p);
      if (d.engine) return { chamber_reference: 100, chamber_reads: near(u, p, 'cal', 100 * chamberError(p)) };
      if (!d.torque) {
        const at = (x: number): number =>
          has(p, 'gauge_frozen') ? (100 * p.ail!.mark!) / p.cap.methalox! : near(u, p, 'cal' + x, x * (p.ail ? gaugeError(p.ail) : 1));
        return { gauge_reference_1: 30, gauge_reads_1: at(30), gauge_reference_2: 80, gauge_reads_2: at(80) };
      }
      const own = { parts: [p] } as unknown as Vessel;
      return {
        charge_reference: 100,
        charge_reads: near(u, p, 'charge', 100 * meterError(own)),
        signal_reference_db: 20,
        signal_reads_db: near(u, p, 'signal', 20 + signalError(own)),
      };
    },
  },
  panel_sweep: {
    desc: 'measure the current of a solar panel in full light',
    time: 60,
    ec: 1,
    fits: fits('jammed_panel'),
    bar: (u, v) => (powerRates(u, v).sun > 0 ? null : 'there is no sunlight here now'),
    run: (u, v, p) => {
      const rated = def(p).solar! * powerRates(u, v).sun;
      return {
        rated_here_ec_s: rated,
        current_ec_s: near(u, p, 'panel', working(p, 'jammed_panel') && (!def(p).deploys || p.dep) ? rated : 0),
        ...(def(p).deploys && !p.dep ? { stowed: true } : {}),
      };
    },
  },
  battery_hold: {
    desc: 'take a battery off the bus, fill it and see how much it keeps',
    time: 900,
    ec: 5,
    fits: fits('weak_battery'),
    run: (u, _, p) => ({
      healthy_keeps_percent: 98,
      keeps_percent: near(u, p, 'hold', has(p, 'weak_battery') ? 100 * holds(p.ail!.k) : 98),
    }),
  },
  isolate: {
    desc: 'switch an electrical part off for a while and watch how far the load on the bus falls',
    time: 240,
    ec: 0,
    fits: fits('short_circuit', 'wheel_friction'),
    run: (u, _, p) => {
      const rated = def(p).draw ?? 0;
      return { rated_draw_ec_s: rated, load_falls_by_ec_s: near(u, p, 'off', rated + (p.ail ? parasite(p.ail) : 0)) };
    },
  },
  slew: {
    desc: 'turn the vessel to and fro with one reaction wheel and compare its torque with the rating',
    time: 180,
    ec: 4,
    fits: fits('wheel_friction'),
    bar: flying,
    run: (u, _, p) => ({ torque_percent_of_rated: near(u, p, 'slew', p.fault ? 0 : 100 * (p.ail ? grip(p.ail) : 1)) }),
  },
  star_sight: {
    desc: 'compare the indicated attitude with the stars',
    time: 400,
    ec: 4,
    fits: fits('gyro_bias'),
    run: (u, _, p) => ({ normal_below_deg: 0.3, difference_deg: near(u, p, 'star', has(p, 'gyro_bias') ? tilt(p.ail!) / DEG : 0.1) }),
  },
  pressure_hold: {
    desc: 'close the valves around a tank or an RCS quad and watch the pressure',
    time: 400,
    ec: 2,
    fits: fits('tank_leak', 'stuck_jet'),
    run: (u, _, p) => ({
      normal_below_percent_per_hour: 0.3,
      lost_percent_per_hour: near(
        u,
        p,
        'press',
        has(p, 'tank_leak') ? 360000 * leakRate(p.ail!) : has(p, 'stuck_jet') ? 3600 * jetLoss(p.ail!) * 2 : 0.1,
      ),
    }),
  },
  loopback: {
    desc: 'send a pattern from the transmitter into the receiver of a command part',
    time: 300,
    ec: 6,
    fits: fits('transponder_fault'),
    run: (u, _, p) => ({ normal_below_percent: 1, errors_percent: near(u, p, 'loop', has(p, 'transponder_fault') ? 38 : 0.2) }),
  },
  antenna_sweep: {
    desc: 'measure the gain of an antenna',
    time: 300,
    ec: 8,
    fits: fits('antenna_loss'),
    run: (u, _, p) => ({
      normal_below_db: 1,
      gain_below_rated_db: near(u, p, 'gain', p.fault ? 60 : p.ail ? 0.4 - 10 * Math.log10(gainLoss(p.ail)) : 0.4),
      ...(def(p).deploys && !p.dep ? { stowed: true } : {}),
    }),
  },
  self_test: {
    desc: 'ask an instrument, recycler or parachute release to report',
    time: 60,
    ec: 1,
    fits: fits('dead_unit'),
    run: (_, _v, p) => ({ answers: working(p, 'dead_unit') }),
  },
};
/** Seconds of outside work for a close inspection, which names what it finds, and for a repair. */
export const INSPECTION = 3600,
  REPAIR = 1800;
