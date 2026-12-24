import { bodyOf } from '../core/telemetry.ts';
import type { SimEvent, Vessel } from '../core/types.ts';
import { capacity, crewOf, total } from '../core/vessel.ts';
import { report } from '../missions/score.ts';
import type { Session } from '../server/session.ts';

/** One line of an episode's event log: a simulator event, or one of the recorder's own `score` and `propellant_out`. */
export interface Mark {
  ut: number;
  type: string;
  msg: string;
  vessel?: string;
  /** Crew aboard and place at that moment. */ crew?: number;
  body?: string;
  score?: number;
}
const FUELS = ['methalox', 'lh2', 'xenon'] as const;

/** Follows a session and returns a function giving its events with the state of the vessel at each. */
export function follow(s: Session): () => Mark[] {
  const at = new WeakMap<SimEvent, { crew: number; body: string }>(),
    own: Mark[] = [],
    dry = new Set<string>(),
    sim = s.sim,
    { event, watch } = sim,
    call = s.call;
  let seen = -1,
    score = NaN;
  const note = (): void => {
    const now = report(s.sim).score;
    if (now !== score) own.push({ ut: sim.u.ut, type: 'score', msg: String((score = now)), score });
  };
  sim.event = (v: Vessel | null, ...rest) => {
    event.call(sim, v, ...rest);
    if (v) at.set(sim.u.events.at(-1)!, { crew: crewOf(v).length, body: v.body });
  };
  sim.watch = (x) => {
    watch?.(x);
    for (const v of sim.u.vessels) {
      if (v.kind !== 'craft' || !(v.throttle > 0)) continue;
      const room = FUELS.reduce((n, r) => n + capacity(v, r), 0),
        left = FUELS.reduce((n, r) => n + total(v, r), 0);
      if (!room || left > 0.02 * room) dry.delete(v.id);
      else if (left < 0.002 * room && !dry.has(v.id)) {
        dry.add(v.id);
        own.push({
          ut: sim.u.ut,
          type: 'propellant_out',
          msg: `${v.name} has used up its propellant.`,
          vessel: v.id,
          body: bodyOf(sim.u, v).id,
        });
      }
    }
    if (sim.u.events.length === seen) return;
    seen = sim.u.events.length;
    note();
  };
  s.call = (...a) => {
    const r = call.apply(s, a);
    note();
    return r;
  };
  note();
  return () =>
    [...sim.u.events.map(({ ut, type, msg, vessel }) => ({ ut, type, msg, vessel })), ...own]
      .map((m, i) => ({ ...m, ...(i < sim.u.events.length ? at.get(sim.u.events[i]) : {}) }))
      .sort((a, b) => a.ut - b.ut);
}

export interface Ending {
  /** Final score. */ score: number;
  crewLost: number;
  ut: number;
  deadline: number;
  /** 'limit' when a limit of the suite ended the episode, 'agent' when the agent finished or stopped. */ by: 'agent' | 'limit';
  /** What ended it, in words. */ how: string;
}
export interface Cause {
  id: string;
  ut: number;
  evidence: string;
}
/** Names of the causes in the order their rules are tried. */
export const CAUSES: Record<string, string> = {
  propellant: 'propellant margin',
  ascent: 'lost in ascent',
  power: 'power',
  crew: 'crew limits',
  encounter: 'missed encounter',
  landing: 'landing failure',
  structure: 'structural failure',
  time: 'ran out of mission time',
  limit: 'ran out of calls or turns',
  quit: 'gave up early',
  unmatched: 'unmatched',
};
/** From this score on, without a death, nothing needs explaining. */
const GOOD = 90;

/**
 * Cause of the main loss of points, or null for a good result. The decisive loss is the last one of a crewed or still
 * needed vessel after the score had stopped rising and with nothing launched afterwards; deaths always count.
 */
export function cause(log: Mark[], end: Ending): Cause | null {
  if (end.score >= GOOD && !end.crewLost) return null;
  const from = new Map<string, string>(),
    spent = new Set<string>();
  let peak = -Infinity,
    gain = -Infinity;
  for (const m of log) {
    if (m.score !== undefined) {
      if (m.score > peak && peak > -Infinity) gain = m.ut;
      peak = Math.max(peak, m.score);
    }
    if (m.type === 'separated') {
      const parent = /; (\S+) keeps/.exec(m.msg)?.[1];
      if (parent && m.vessel) from.set(m.vessel, parent);
    }
    // A carrier that has been let go may burn up without harm.
    if (m.type === 'separated' && m.vessel) spent.add(m.vessel);
    if (m.type === 'undocked' || m.type === 'docked')
      for (const [, id] of m.msg.matchAll(/\((v\d+)\)/g)) m.type === 'docked' ? spent.delete(id) : spent.add(id);
  }
  const line = (id?: string): string[] => (id ? [id, ...(from.has(id) ? line(from.get(id)) : [])] : []),
    after = (t: number, type: RegExp): boolean => log.some((m) => m.ut > t && type.test(m.type)),
    give = (id: string, m: { ut: number; msg: string }): Cause => ({ id, ut: m.ut, evidence: m.msg });

  const losses = log.filter(
      (m) =>
        m.type === 'crew_lost' ||
        (m.type === 'vessel_lost' && m.ut >= gain && !/hit the asteroid/.test(m.msg) && !(spent.has(m.vessel!) && !m.crew)),
    ),
    last = losses.findLast((m) => m.type === 'crew_lost') ?? losses.at(-1),
    fatal = last && (last.type === 'crew_lost' || !after(last.ut, /^rollout$/)) ? last : null;
  /** State of a vessel that began before a moment and had not ended by then. */
  const lasting = (ids: string[], begin: string, over: RegExp, t: number): Mark | undefined => {
    const m = log.findLast((x) => x.type === begin && x.ut <= t && ids.includes(x.vessel!));
    return m && !log.some((x) => over.test(x.type) && ids.includes(x.vessel!) && x.ut > m.ut && x.ut <= t) ? m : undefined;
  };
  if (fatal) {
    const ids = line(fatal.vessel),
      before = log.filter((m) => m.ut <= fatal.ut && ids.includes(m.vessel!)),
      why = log
        .filter((m) => m.ut === fatal.ut && m.vessel === fatal.vessel && /_lost$|destroyed$/.test(m.type))
        .map((m) => m.msg)
        .join(' '),
      flown = (t: RegExp): boolean => before.some((m) => t.test(m.type)),
      dry = lasting(ids, 'propellant_out', /^docked$/, fatal.ut),
      dark = lasting(ids, 'power_out', /^power_restored$/, fatal.ut),
      told = { ut: fatal.ut, msg: why };
    if (dry) return { id: 'propellant', ut: dry.ut, evidence: `${dry.msg} ${why}` };
    if (flown(/^rollout$/) && !flown(/^(orbit|soi_change|parachute)$/) && !/died:/.test(why)) return give('ascent', told);
    if (dark) return { id: 'power', ut: dark.ut, evidence: `${dark.msg} ${why}` };
    if (/died:/.test(why)) return give('crew', told);
    if (/collided/.test(why)) return give('encounter', told);
    // What breaks up in the air falls to the ground later.
    const broke = before.find((m) => m.type === 'part_destroyed' && /structural failure/.test(m.msg));
    if (broke) return give('structure', broke);
    if (/hit (water|ground)|overheated|flew into|crushed/.test(why)) return give('landing', told);
    return give('structure', told);
  }
  const late = log.filter((m) => m.ut >= gain),
    open = (type: string, over: RegExp): Mark | undefined => {
      const m = late.findLast((x) => x.type === type);
      return m && !after(m.ut, over) ? m : undefined;
    },
    MOVED = /^(rollout|docked|soi_change|orbit|autopilot_done|landed|splashdown|recovered)$/,
    dry = open('propellant_out', /^(rollout|docked|recovered|landed|splashdown)$/),
    dark = open('power_out', /^(rollout|power_restored|recovered)$/),
    miss = open('node_missed', MOVED) ?? open('asteroid_impact', /^rollout$/) ?? open('autopilot_failed', MOVED),
    tipped = open('landed', /^(rollout|liftoff|recovered)$/);
  if (dry) return give('propellant', dry);
  if (dark) return give('power', dark);
  if (miss && !(miss.type === 'autopilot_failed' && !/: (rendezvous|dock|match|node) /.test(miss.msg))) return give('encounter', miss);
  if (tipped && /TIPPED OVER/.test(tipped.msg)) return give('landing', tipped);
  const over = log.find((m) => m.type === 'mission_failed');
  if (over) return give('time', over);
  if (end.by === 'limit') return { id: 'limit', ut: end.ut, evidence: end.how };
  if (end.score < 60 && end.ut < 0.9 * end.deadline)
    return {
      id: 'quit',
      ut: end.ut,
      evidence: `${end.how} with ${Math.round(100 * (1 - end.ut / end.deadline))}% of the mission time left.`,
    };
  return { id: 'unmatched', ut: end.ut, evidence: end.how };
}
