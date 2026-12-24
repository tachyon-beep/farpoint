import { compile } from './expr.ts';
import { MODES, VARS } from './telemetry.ts';
import type { Vessel } from './types.ts';
import { def } from './vessel.ts';

export interface Phase {
  name?: string;
  /** Actions on entry. */ do?: string[];
  throttle?: number | string;
  /** Pitch and heading, deg; steer in the local horizon frame. */ pitch?: number | string;
  heading?: number | string;
  /** Attitude mode instead of pitch and heading. */ attitude?: string;
  /** Condition ending the phase; omit to hold until the program is replaced. */ until?: string;
}
export interface Trigger {
  when: string;
  do: string[];
  repeat?: boolean;
}
export interface Program {
  phases: Phase[];
  triggers?: Trigger[];
  autostage?: boolean;
}

export const ACTIONS: Record<string, string> = {
  __proto__: null as never,
  stage: 'fire the next stage',
  cutoff: 'throttle to zero',
  legs_down: 'extend legs',
  legs_up: 'retract legs',
  solar_open: 'deploy panels',
  solar_close: 'stow panels',
  antennas: 'deploy dishes',
  chutes: 'arm all parachutes (each opens when safe)',
  cut_chutes: 'release open parachutes',
  rcs_on: 'enable RCS',
  rcs_off: 'disable RCS',
  science: 'run every experiment that works here',
  'activate:<part id>': 'start an engine or generator',
  'shutdown:<part id>': 'stop an engine',
  'separate:<part id>': 'fire a decoupler',
  'translate:<forward>;<right>;<up>': 'RCS velocity change in m/s; each value may be an expression',
  'set:<name>=<expression>': 'store a program variable, then usable by name in later expressions',
  execute_node: 'execute the next node (standard assist or higher)',
  pause: 'return control to the caller',
  end: 'end the program',
};

/** Checks a program against the vessel; returns every problem found. */
export function lint(p: Program, v: Vessel, assist = 'full'): string[] {
  const errs: string[] = [],
    sets = new Set<string>();
  const acts = (l: unknown, where: string): void => {
    if (l === undefined) return;
    if (!Array.isArray(l)) {
      errs.push(`${where}.do must be an array of action strings.`);
      return;
    }
    for (const a of l) {
      if (typeof a !== 'string') {
        errs.push(`${where}: action must be a string.`);
        continue;
      }
      const [k, arg] = a.split(/:(.*)/s);
      if (k === 'set') {
        const m = /^([A-Za-z_]\w*)=(.+)$/.exec(arg ?? '');
        if (!m) errs.push(`${where}: use set:name=expression.`);
        else if (m[1] in VARS) errs.push(`${where}: '${m[1]}' is a built-in variable; choose another name.`);
        else expr(m[2], where);
        continue;
      }
      if (k === 'translate') {
        const l = (arg ?? '').split(';');
        if (l.length !== 3) errs.push(`${where}: use translate:forward;right;up.`);
        else l.forEach((e) => expr(e, where));
        continue;
      }
      if (['activate', 'shutdown', 'separate'].includes(k)) {
        if (!v.parts.some((q) => q.id === arg)) errs.push(`${where}: no part '${arg}' on this vessel.`);
        else if (k === 'separate' && !def(v.parts.find((q) => q.id === arg)!).decouple) errs.push(`${where}: '${arg}' is not a decoupler.`);
        continue;
      }
      if (k === 'execute_node' && assist === 'manual') {
        errs.push(`${where}: execute_node needs assist level 'standard'.`);
        continue;
      }
      if (!(k in ACTIONS) || arg !== undefined) errs.push(`${where}: unknown action '${a}'. Actions: ${Object.keys(ACTIONS).join(', ')}.`);
    }
  };
  const expr = (e: unknown, where: string): void => {
    if (e === undefined || typeof e === 'number') return;
    if (typeof e !== 'string') {
      errs.push(`${where} must be a number or an expression string.`);
      return;
    }
    try {
      for (const n of compile(e).names)
        if (!(n in VARS) && !sets.has(n)) errs.push(`${where}: unknown variable '${n}'. Variables: ${Object.keys(VARS).join(', ')}.`);
    } catch (x) {
      errs.push(`${where}: ${(x as Error).message}`);
    }
  };
  if (!p || !Array.isArray(p.phases) || !p.phases.length) return ['Program needs a non-empty phases array.'];
  const plain = (x: unknown): boolean => typeof x === 'object' && x !== null && !Array.isArray(x);
  if (p.triggers !== undefined && !Array.isArray(p.triggers)) return ['triggers must be an array.'];
  if (!p.phases.every(plain) || !(p.triggers ?? []).every(plain)) return ['Every phase and trigger must be an object.'];
  for (const k of Object.keys(p))
    if (!['phases', 'triggers', 'autostage'].includes(k)) errs.push(`Unknown program field '${k}'. Fields: phases, triggers, autostage.`);
  if (p.phases.length > 60 || (p.triggers?.length ?? 0) > 40) return ['Program is limited to 60 phases and 40 triggers.'];
  for (const l of [...p.phases.map((x) => x.do), ...(p.triggers ?? []).map((x) => x.do)])
    if (Array.isArray(l))
      for (const a of l) {
        const m = /^set:([A-Za-z_]\w*)=/.exec(String(a));
        if (m) sets.add(m[1]);
      }
  p.phases.forEach((x, i) => {
    const w = `phases[${i}]`;
    for (const k of Object.keys(x))
      if (!['name', 'do', 'throttle', 'pitch', 'heading', 'attitude', 'until'].includes(k)) errs.push(`${w}: unknown field '${k}'.`);
    expr(x.throttle, w + '.throttle');
    expr(x.pitch, w + '.pitch');
    expr(x.heading, w + '.heading');
    expr(x.until, w + '.until');
    acts(x.do, w);
    if (x.attitude !== undefined && !(MODES as readonly string[]).includes(x.attitude))
      errs.push(`${w}: unknown attitude '${x.attitude}'. Modes: ${MODES.join(', ')}.`);
    if (x.attitude && x.attitude !== 'pitch_heading' && (x.pitch !== undefined || x.heading !== undefined))
      errs.push(`${w}: use either attitude or pitch/heading.`);
  });
  (p.triggers ?? []).forEach((x, i) => {
    for (const k of Object.keys(x)) if (!['when', 'do', 'repeat'].includes(k)) errs.push(`triggers[${i}]: unknown field '${k}'.`);
    if (!x.when) errs.push(`triggers[${i}]: missing when.`);
    expr(x.when, `triggers[${i}].when`);
    acts(x.do ?? null, `triggers[${i}]`);
  });
  return errs;
}

/** Remarks on a valid program that would probably go wrong. */
export function cautions(p: Program, v: Vessel): string[] {
  if (!v.strict) return [];
  const few = v.parts.filter((q) => def(q).engine?.ignitions !== undefined && def(q).engine!.fuel !== 'solid'),
    out: string[] = [];
  if (!few.length) return out;
  p.phases.forEach((x, i) => {
    // A lower clamp bound of zero or a zero branch can switch the engine off and on many times within one phase.
    if (typeof x.throttle === 'string' && /,\s*0(\.0*)?\s*,[^,()]*\)\s*$|[?:]\s*0(\.0*)?\s*(:|\)|$)/.test(x.throttle))
      out.push(
        `phases[${i}]${x.name ? ` (${x.name})` : ''}: this throttle can fall to 0 and rise again, and every restart uses an ignition. Left: ${few
          .map((q) => `${q.id} ${def(q).engine!.ignitions! - (q.starts ?? 0)}`)
          .join(', ')}. A lower bound of 0.01 keeps the engine at its minimum thrust instead.`,
      );
  });
  return out;
}
