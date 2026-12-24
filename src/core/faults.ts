import { hash01 } from './rng.ts';
import type { PartDef } from './parts.ts';
import type { Universe, Vessel, VPart } from './types.ts';
import { def } from './vessel.ts';
import { DEG, qaxis, type Quat } from './vec.ts';

/** What a caller first notices; several causes share each. */
export type Symptom = 'thrust' | 'propellant' | 'charge' | 'attitude' | 'signal' | 'unit';
interface Kind {
  symptom: Symptom;
  text: string;
  fits: (d: PartDef) => boolean;
  /** A remote power cycle cures it. */ reset?: true;
  /** Only the instrument is wrong. */ sensor?: true;
}
const engine = (d: PartDef): boolean => !!d.engine && ['methalox', 'lh2'].includes(d.engine.fuel),
  tank = (d: PartDef): boolean => d.cat === 'tank' && !!d.res?.methalox,
  battery = (d: PartDef): boolean => d.cat === 'power' && !!d.res?.ec,
  core = (d: PartDef): boolean => d.cat === 'command' && !!d.torque;

/** Hidden faults of expert realism, by the name used to state a suspicion. */
export const CAUSES = {
  injector_clog: { symptom: 'thrust', text: 'blocked injector: less propellant gets through the engine', fits: engine },
  mixture_drift: { symptom: 'thrust', text: 'wrong mixture: full flow burns badly and the engine runs hot', fits: engine },
  feed_leak: { symptom: 'thrust', text: 'propellant escapes between tank and engine while it runs', fits: engine },
  chamber_sensor: { symptom: 'thrust', text: 'chamber pressure sensor reads low', fits: engine, reset: true, sensor: true },
  tank_leak: { symptom: 'propellant', text: 'tank loses propellant all the time', fits: tank },
  gauge_drift: { symptom: 'propellant', text: 'tank gauge reads too low', fits: tank, reset: true, sensor: true },
  gauge_frozen: { symptom: 'propellant', text: 'tank gauge is stuck at one value', fits: tank, reset: true, sensor: true },
  jammed_panel: { symptom: 'charge', text: 'solar panel delivers nothing', fits: (d) => !!d.solar },
  weak_battery: { symptom: 'charge', text: 'cells no longer hold a full charge', fits: battery },
  short_circuit: {
    symptom: 'charge',
    text: 'part draws current all the time',
    fits: (d) => battery(d) || !!d.antenna || !!(d.torque && d.cat === 'control'),
  },
  charge_meter: { symptom: 'charge', text: 'charge meter reads too low', fits: core, reset: true, sensor: true },
  wheel_friction: { symptom: 'attitude', text: 'reaction wheel bearing drags: little torque, extra load', fits: (d) => !!d.torque },
  stuck_jet: { symptom: 'attitude', text: 'RCS valve stays open: loses monopropellant and pushes the vessel round', fits: (d) => !!d.rcs },
  gyro_bias: {
    symptom: 'attitude',
    text: 'attitude reference is tilted: the nose is not where the readings say',
    fits: core,
    reset: true,
    sensor: true,
  },
  antenna_loss: { symptom: 'signal', text: 'antenna has lost most of its gain', fits: (d) => !!d.antenna },
  transponder_fault: { symptom: 'signal', text: 'radio drops out at intervals', fits: core, reset: true },
  signal_meter: { symptom: 'signal', text: 'signal meter reads low', fits: core, reset: true, sensor: true },
  dead_unit: {
    symptom: 'unit',
    text: 'instrument, recycler or parachute does not respond',
    fits: (d) => !!(d.exp || d.recycle || d.chute),
  },
} satisfies Record<string, Kind>;
export type Cause = keyof typeof CAUSES;
export const kindOf = (c: Cause): Kind => CAUSES[c];
export const isCause = (x: string): x is Cause => Object.hasOwn(CAUSES, x);
export const causesFor = (d: PartDef): Cause[] => (Object.keys(CAUSES) as Cause[]).filter((c) => kindOf(c).fits(d));

/** A hidden fault at work in a part. */
export interface Ailment {
  cause: Cause;
  since: number;
  /** Severity, 0 to 1. */ k: number;
  /** How far a slow instrument error has developed, 0 to 1. */ grown: number;
  /** Value at onset: a stuck gauge's reading, or an engine's burn time. */ mark?: number;
  /** Its symptom has been reported. */ told?: true;
  /** Confirmed by inspection, so it may be named. */ found?: true;
}
export function inflict(u: Universe, v: Vessel, p: VPart, cause: Cause, k = hash01(u.sys.seed, `${p.key ?? v.id + p.id}/size`)): void {
  p.fate = undefined;
  p.ail = { cause, since: u.ut, k, grown: 0 };
  if (cause === 'gauge_frozen') p.ail.mark = p.res.methalox ?? 0;
  if (kindOf(cause).symptom === 'thrust') p.ail.mark = p.burn ?? 0;
  v.rev++;
}
export const has = (p: VPart, c: Cause): boolean => p.ail?.cause === c;
/** Severity of a fault present anywhere aboard, or null. */
export const worst = (v: Vessel, c: Cause): number | null =>
  v.parts.reduce<number | null>((m, p) => (has(p, c) ? Math.max(m ?? 0, p.ail!.k) : m), null);

// ---- Physical effects ----------------------------------------------------------------

/** Thrust and propellant flow relative to a healthy engine. */
export function engineEffect(a: Ailment): { push: number; flow: number } {
  if (a.cause === 'injector_clog') return { push: 0.8 - 0.25 * a.k, flow: 0.8 - 0.25 * a.k };
  if (a.cause === 'mixture_drift' || a.cause === 'feed_leak') return { push: 0.72 - 0.12 * a.k, flow: 1 };
  return { push: 1, flow: 1 };
}
/** Extra electrical load, units/s. */
export const parasite = (a: Ailment): number =>
  a.cause === 'short_circuit' ? 0.3 + 0.3 * a.k : a.cause === 'wheel_friction' ? 0.12 + 0.08 * a.k : a.cause === 'stuck_jet' ? 0.1 : 0;
export const grip = (a: Ailment): number => (a.cause === 'wheel_friction' ? 0.4 - 0.2 * a.k : 1);
/** Share of capacity a weak battery still holds. */
export const holds = (k: number): number => 0.45 - 0.15 * k;
/** Tank leak, fraction of capacity per second. */
export const leakRate = (a: Ailment): number => 0.5e-5 + 0.7e-5 * a.k;
/** Monopropellant lost through an open jet, kg/s. */
export const jetLoss = (a: Ailment): number => 0.0015 + 0.0015 * a.k;
export const gainLoss = (a: Ailment): number => (a.cause === 'antenna_loss' ? 10 ** -(1.2 + 0.6 * a.k) : 1);
const CYCLE = 3600;
const outage = (a: Ailment): number => 1200 + 600 * a.k;
export const silent = (v: Vessel, ut: number): boolean =>
  v.parts.some((p) => has(p, 'transponder_fault') && (ut - p.ail!.since) % CYCLE < outage(p.ail!));

// ---- Instrument errors ----------------------------------------------------------------

export const chamberError = (p: VPart): number => (has(p, 'chamber_sensor') ? 0.75 - 0.2 * p.ail!.k : 1);
export const meterError = (v: Vessel): number =>
  v.parts.reduce((m, p) => (has(p, 'charge_meter') ? m * (1 - (0.35 + 0.25 * p.ail!.k) * p.ail!.grown) : m), 1);
export const gaugeError = (a: Ailment): number => (a.cause === 'gauge_drift' ? 1 - (0.25 + 0.25 * a.k) * a.grown : 1);
export const signalError = (v: Vessel): number => v.parts.reduce((m, p) => (has(p, 'signal_meter') ? m - 9 - 6 * p.ail!.k : m), 0);
/** Angle between the true and the indicated attitude, rad. */
export const tilt = (a: Ailment): number => (4 + 5 * a.k) * DEG;
export function gyroError(v: Vessel): Quat | null {
  const a = v.parts.find((p) => has(p, 'gyro_bias'))?.ail;
  return a ? qaxis([Math.cos(40 * a.k), Math.sin(40 * a.k), 0], tilt(a)) : null;
}

// ---- Timing ---------------------------------------------------------------------------

/** Seconds after onset at which a symptom has become plain. */
export const NOTICE = 600;
/** Next instant at which a hidden fault changes something, so coasts stop there. */
export function nextTurn(v: Vessel, ut: number): number {
  let t = Infinity;
  for (const p of v.parts) {
    const a = p.ail;
    if (!a) continue;
    if (!a.told && kindOf(a.cause).symptom !== 'thrust') t = Math.min(t, a.since + NOTICE);
    if (a.cause === 'transponder_fault') {
      const x = (ut - a.since) % CYCLE;
      t = Math.min(t, ut + (x < outage(a) ? outage(a) : CYCLE) - x);
    }
  }
  return t;
}

/** Repair kits a crewed part carries unless the scenario says otherwise. */
export const KITS = 3;
export const kits = (v: Vessel): number => v.parts.reduce((n, p) => n + (def(p).crew ? (p.kits ?? KITS) : 0), 0);
export function useKit(v: Vessel): void {
  const p = v.parts.find((x) => def(x).crew && (x.kits ?? KITS) > 0)!;
  p.kits = (p.kits ?? KITS) - 1;
}
