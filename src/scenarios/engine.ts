import { hash01 } from '../core/rng.ts';
import { Pilot } from '../eval/pilot.ts';
import { remember } from '../missions/registry.ts';
import type { Mission, ScenarioState } from '../missions/types.ts';
import { Session } from '../server/session.ts';
import { castaways } from './castaways.ts';
import { convoy } from './convoy.ts';
import { prospector } from './prospector.ts';
import { shield } from './shield.ts';
import { stricken } from './stricken.ts';
import { tanker } from './tanker.ts';
import { type Blueprint, type Context, type Family, type Identity, SLACK } from './types.ts';

export const FAMILIES: Record<string, Family> = Object.assign(
  Object.create(null),
  Object.fromEntries([tanker, castaways, prospector, shield, convoy, stricken].map((f) => [f.id, f])),
);
/** Smallest acceptable room between the reference result and the bound. */
const ROOM = 1.3;

/** An instance that cannot be offered. */
export class ScenarioError extends Error {}
export interface Limits {
  budget: number;
  deadline: number;
  need: { funds: number; time: number };
}
export interface Instance {
  mission: Mission;
  scenario: ScenarioState;
}
interface Outcome {
  value: number;
  peak: number;
  time: number;
  error: string | null;
}

function context(id: Identity): Context {
  const rnd = (key: string): number => hash01(id.seed, `scenario/${id.family}/${key}`);
  return { ...id, rnd, pick: (key, a, b) => a + Math.floor(rnd(key) * (b - a + 1)) };
}
function missionFrom(f: Family, b: Blueprint, l: Limits, level: number): Mission {
  return {
    id: f.id,
    title: f.title,
    tier: level,
    brief: b.brief,
    hints: b.hints,
    budget: l.budget,
    deadline: l.deadline,
    crewed: b.crewed,
    setup: b.setup,
    objectives: b.steps.map((o) => ({ ...o, points: 0 })),
    par: { cost: l.need.funds, time: l.need.time },
    realism: b.realism,
    measure: b.measure,
    directives: b.directives,
    need: l.need,
    massLimit: b.massLimit,
    grounded: b.grounded,
  };
}
/** Flies the reference solution under given limits. */
function attempt(f: Family, id: Identity, trial: Limits): Outcome {
  const s = new Session({ mission: f.id, assist: 'full', seed: id.seed, realism: id.realism, level: id.level, world: id.world, trial });
  let error: string | null = null;
  try {
    f.witness(new Pilot({ call: (tool, args) => s.call(tool, args) }), context(id));
  } catch (e) {
    error = (e as Error).message;
  }
  const u = s.sim.u,
    failed = u.mission.failed;
  s.call('finish_mission', {});
  return { value: s.report().scenario!.value, peak: u.peak, time: u.ut, error: error ?? failed };
}

const ready = new Map<string, Instance | ScenarioError>();
/**
 * Lays out an instance and proves it can be done: the reference solution flies it once to find out what it needs, then
 * again under the final limits with all directives. With `trial`, returns the instance under those limits unproven.
 */
export function prepare(id: Identity, trial?: Limits): Instance {
  const f = FAMILIES[id.family];
  if (!f) throw new ScenarioError(`No scenario family '${id.family}'. Families: ${Object.keys(FAMILIES).join(', ')}.`);
  if (!(Number.isInteger(id.level) && id.level >= 1 && id.level <= 5)) throw new ScenarioError('level must be a whole number from 1 to 5.');
  const offer = (l: Limits, witness: number, bound: number): Instance => {
    const mission = missionFrom(f, f.make(context(id)), l, id.level),
      scenario: ScenarioState = { family: f.id, level: id.level, world: id.world, witness, bound };
    remember(scenario, id.seed, mission);
    return { mission, scenario };
  };
  if (trial) return offer(trial, 1, 2);
  const key = JSON.stringify(id),
    known = ready.get(key);
  if (known instanceof ScenarioError) throw known;
  if (!known) {
    const made = prove(f, id);
    ready.set(key, made instanceof ScenarioError ? made : offer(made.limits, made.witness, made.bound));
    return prepare(id);
  }
  remember(known.scenario, id.seed, known.mission);
  return { mission: known.mission, scenario: { ...known.scenario } };
}
function prove(f: Family, id: Identity): { limits: Limits; witness: number; bound: number } | ScenarioError {
  const refuse = (why: string): ScenarioError =>
      new ScenarioError(
        `Scenario ${f.id} level ${id.level} seed ${id.seed} (${id.world} world) is not offered: ${why}. Try seed ${id.seed + 1}.`,
      ),
    plan = f.make(context(id)),
    free = attempt(f, id, { budget: 1e7, deadline: 3e8, need: { funds: 0, time: 0 } });
  if (free.error || !(free.value > 0)) return refuse(`the reference solution fails (${(free.error ?? 'no result').slice(0, 160)})`);
  const slack = SLACK[id.level - 1],
    cut = (k: 'funds' | 'time'): number => plan.directives.reduce((n, d) => n + Math.max(0, d[k] ?? 0), 0),
    need = { funds: Math.ceil(free.peak / 100) * 100, time: Math.ceil(free.time / 60) * 60 },
    // What directives take away later is added at the start, so the stated slack remains after them.
    limits = { budget: Math.round(need.funds * (slack + cut('funds'))), deadline: Math.round(need.time * (slack + cut('time'))), need },
    final = attempt(f, id, limits);
  if (final.error) return refuse(`the reference solution fails under the final limits (${final.error.slice(0, 160)})`);
  if (!(final.value > 0.5 * free.value)) return refuse('the reference result collapses under the final limits');
  const bound = plan.bound(final.value);
  if (bound < ROOM * final.value) return refuse('there is too little room to improve on the reference solution');
  return { limits, witness: final.value, bound };
}
/** Clears proven instances; for tests. */
export const forget = (): void => ready.clear();
