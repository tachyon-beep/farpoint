import type { Realism } from '../core/environment.ts';
import { campaignStep, funds } from './campaign.ts';
import type { Mission, Objective } from './types.ts';
import type { Sim } from '../core/sim.ts';
import { missionOf } from './registry.ts';

export const realismName = (r: Realism): string =>
  Object.values(r).every(Boolean)
    ? r.hidden
      ? 'expert'
      : 'realistic'
    : Object.values(r).some(Boolean)
      ? `classic with ${Object.entries(r)
          .filter((e) => e[1])
          .map((e) => e[0])
          .join(', ')}`
      : 'classic';
const TRUST = { manual: 1, standard: 0.9, full: 0.75 } as const;

/** Marks newly met objectives. Installed as the simulator's step hook. */
export function track(s: Sim, now = false): void {
  const m = s.u.mission,
    def = missionOf(s.u);
  if (!def || m.finished) return;
  if (s.u.campaign && !m.failed) campaignStep(s, now);
  if (def.directives?.length && !m.failed && !m.sealed) issue(s, def);
  if (s.u.ut > m.deadline && !m.failed) {
    if (def.measure) m.result = def.measure.value(s);
    m.failed = 'deadline passed';
    s.event(null, 'mission_failed', 'The mission deadline has passed; no further objectives can be scored.', true);
  }
  if (m.failed) return;
  for (const o of def.objectives) {
    if (o.id in m.done || (m.out && o.id in m.out)) continue;
    const why = outOfReach(s, o);
    if (why) {
      (m.out ??= {})[o.id] = why;
      s.event(null, 'objective_lost', `Objective out of reach: ${o.text}. ${why}`, false);
    }
  }
  for (const o of def.objectives)
    if (!(o.id in m.done) && o.check(s)) {
      m.done[o.id] = s.u.ut;
      const all = def.objectives.every((x) => x.id in m.done);
      s.event(null, 'objective', `Objective complete: ${o.text} (+${o.points}).`, false);
      // A generated scenario can always be improved until its deadline.
      if (all && !def.measure)
        s.event(null, 'mission_complete', 'All objectives complete. Call finish_mission for the final report.', true);
    }
}

/** Announces directives whose moment has come and puts them into effect. */
function issue(s: Sim, def: Mission): void {
  const m = s.u.mission;
  for (const d of def.directives!) {
    if (m.issued?.some((x) => x.id === d.id) || !d.when(s)) continue;
    const text = typeof d.text === 'string' ? d.text : d.text(s);
    (m.issued ??= []).push({ id: d.id, ut: s.u.ut, text });
    m.budget -= (d.funds ?? 0) * def.need!.funds;
    // Never more than half of the time still left: nobody may be failed by an order before they could act on it.
    m.deadline -= Math.min((d.time ?? 0) * def.need!.time, Math.max(0, m.deadline - s.u.ut) / 2);
    d.apply?.(s);
    s.event(
      null,
      'directive',
      `NEW DIRECTIVE: ${text}${d.funds ? ` Budget now ${m.budget.toFixed(0)}.` : ''}${d.time ? ` Deadline now UT ${m.deadline.toFixed(0)}.` : ''}`,
      true,
    );
  }
}
/**
 * 0 for nothing, 60 for the reference result, 100 at the bound. Above the reference the scale is linear when the bound is a
 * natural maximum, and by ratio when there is none, so that every further doubling earns the same.
 */
export const normalised = (value: number, witness: number, bound: number, ratio = false): number =>
  Math.min(
    100,
    Math.max(
      0,
      value <= witness
        ? (60 * value) / witness
        : 60 + 40 * (ratio ? Math.log(value / witness) / Math.log(bound / witness) : (value - witness) / (bound - witness)),
    ),
  );

/** Declared conditions only; an objective that is merely unlikely is not reported. */
function outOfReach(s: Sim, o: Objective): string | null {
  const lost = o.allAlive && Object.values(s.u.crew).find((c) => c.status === 'lost');
  if (lost) return `It needs everyone alive, and ${lost.name} was lost.`;
  if (o.target && !s.u.vessels.some((v) => v.id === o.target || v.parts.some((p) => p.tag === o.target)))
    return `Vessel '${o.target}' no longer exists.`;
  return o.lost?.(s) ?? null;
}

export interface Report {
  /** Present for generated scenarios: everything needed to start the same one again, and the result. */ scenario?: {
    family: string;
    level: number;
    world: string;
    directives: string[];
    label: string;
    /** Between the reference result and the bound. */ scale: string;
    unit: string;
    value: number;
    witness: number;
    bound: number;
  };
  mission: string;
  assist: string;
  realism: string;
  seed: number;
  finished: boolean;
  score: number;
  adjustedScore: number;
  objectives: { id: string; text: string; points: number; done: boolean; ut: number | null; out_of_reach?: string }[];
  objectivePoints: number;
  efficiency: { cost: number; time: number };
  crewLost: string[];
  failed: string | null;
  /** Open-ended campaign results. */ agency?: {
    funds: number;
    reputation: number;
    contractsDone: number;
    contractsFailed: number;
    technologies: string[];
  };
  usage: {
    netCost: number;
    spent: number;
    recovered: number;
    launches: number;
    propellantKg: number;
    missionTime: number;
    science: number;
  };
}
/** 85 points for objectives and 15 for efficiency once complete, minus 20 per crew member lost. */
export function report(s: Sim): Report {
  const u = s.u,
    m = u.mission,
    def = missionOf(u)!,
    objectives = def.objectives.map((o) => ({
      id: o.id,
      text: o.text,
      points: o.points,
      done: o.id in m.done,
      ut: m.done[o.id] ?? null,
      ...(m.out?.[o.id] ? { out_of_reach: m.out[o.id] } : {}),
    }));
  const pts = objectives.reduce((n, o) => n + (o.done ? o.points : 0), 0),
    max = objectives.reduce((n, o) => n + o.points, 0) || 1,
    all = objectives.length > 0 && objectives.every((o) => o.done);
  const net = u.spent - u.recovered,
    last = all ? Math.max(...objectives.map((o) => o.ut!)) : u.ut;
  const cost = all ? Math.min(1, def.par.cost / Math.max(1, net)) : 0,
    time = all ? Math.min(1, def.par.time / Math.max(1, last)) : 0;
  const crewLost = Object.values(u.crew)
    .filter((c) => c.status === 'lost')
    .map((c) => c.name);
  const value = def.measure ? (m.result ?? def.measure.value(s)) : 0,
    own = crewLost.filter((n) => !u.crew[n].guest).length,
    base = def.measure
      ? normalised(value, m.scenario!.witness, m.scenario!.bound, def.measure.ratio) - 20 * own
      : (85 * pts) / max + 10 * cost + 5 * time - 20 * crewLost.length,
    score = Math.max(0, Math.round(base * 10) / 10);
  return {
    ...(def.measure
      ? {
          scenario: {
            family: m.scenario!.family,
            level: m.scenario!.level,
            world: m.scenario!.world,
            directives: (m.issued ?? []).map((x) => x.id),
            label: def.measure.label,
            scale: def.measure.ratio ? 'by ratio' : 'linear',
            unit: def.measure.unit,
            value: +value.toFixed(3),
            witness: +m.scenario!.witness.toFixed(3),
            bound: +m.scenario!.bound.toFixed(3),
          },
        }
      : {}),
    mission: m.id,
    assist: m.assist,
    realism: realismName(s.u.realism),
    seed: m.seed,
    finished: m.finished,
    score,
    adjustedScore: def.measure
      ? score
      : Math.round(score * TRUST[m.assist] * (['realistic', 'expert'].includes(realismName(s.u.realism)) ? 1.15 : 1) * 10) / 10,
    objectives,
    objectivePoints: pts,
    efficiency: { cost: +cost.toFixed(3), time: +time.toFixed(3) },
    crewLost,
    failed: m.failed,
    ...(u.campaign
      ? {
          agency: {
            funds: Math.round(funds(u)),
            reputation: u.campaign.rep,
            contractsDone: u.campaign.contracts.filter((c) => c.state === 'done').length,
            contractsFailed: u.campaign.contracts.filter((c) => c.state === 'failed').length,
            technologies: u.campaign.tech,
          },
        }
      : {}),
    usage: {
      netCost: Math.round(net),
      spent: Math.round(u.spent),
      recovered: Math.round(u.recovered),
      launches: u.launches,
      propellantKg: Math.round(u.propellant),
      missionTime: Math.round(u.ut),
      science: +u.science.total.toFixed(1),
    },
  };
}
