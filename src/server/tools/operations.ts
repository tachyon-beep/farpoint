import { z } from 'zod';
import { len, sub } from '../../core/vec.ts';
import { type Resource } from '../../core/parts.ts';
import { type VPart } from '../../core/types.ts';
import { fit, repairPart } from '../../core/hazards.ts';
import { crewOf, def } from '../../core/vessel.ts';
import { bodyOf } from '../../core/telemetry.ts';
import { evaAllowed, EXPERIMENTS, moveCrew, sample, situation, transmit } from '../../core/operations.ts';
import { command, num, S, vessel, known, fail, pick, type Tool, F } from './shared.ts';

export const operationsTools: Record<string, Tool> = {
  science: {
    inert: (a) => a.action === 'list',
    desc: 'action list: stored data and what can be measured here. run: use instruments (one part, or all). transmit: send stored data (needs link and charge).',
    roles: S,
    input: z.object({ vessel: vessel.optional(), action: z.enum(['list', 'run', 'transmit']), part: z.string().optional() }),
    run: (s, a) => {
      const v = a.action === 'list' ? pick(s, a.vessel) : command(s, a.vessel),
        u = s.sim.u;
      if (a.action === 'transmit') return { result: transmit(s.sim, v), total_science: u.science.total };
      if (a.action === 'list')
        return {
          situation: situation(u, v),
          biome: s.sim.where(v).biome,
          stored: v.parts.flatMap((p) =>
            p.data.map((d) => ({ part: p.id, title: d.title, value_if_returned: d.value * (1 - (u.science.subjects[d.subject] ?? 0)) })),
          ),
          instruments: v.parts
            .filter((p) => def(p).exp)
            .map((p) => ({
              part: p.id,
              experiment: def(p).exp,
              works_here: EXPERIMENTS[def(p).exp!].where.includes(situation(u, v)) && !(EXPERIMENTS[def(p).exp!].air && !bodyOf(u, v).atm),
              spent: p.used || undefined,
            })),
          total_science: u.science.total,
        };
      const l = v.parts.filter((p) => def(p).exp && (!a.part || p.id === a.part || p.id.startsWith(a.part + '#')));
      if (!l.length) fail(a.part ? `No instrument '${a.part}'.` : `${v.name} has no instruments.`);
      return { results: l.map((p) => sample(s.sim, v, def(p).exp!, p)) };
    },
  },
  crew: {
    inert: (a) => a.action === 'roster',
    desc: 'action roster: all crew. crew_report, eva_report, sample (landed), flag (landed): done by crew aboard. repair: name goes on EVA to fix to_part, on to_vessel if given (within 60 m and 1 m/s); engineers always succeed. transfer: move a named crew member to another part or to a nearby or docked vessel (within 200 m and 2 m/s).',
    roles: S,
    input: z.object({
      vessel: vessel.optional(),
      action: z.enum(['roster', 'crew_report', 'eva_report', 'sample', 'flag', 'repair', 'transfer']),
      name: z.string().optional(),
      to_vessel: z.string().optional(),
      to_part: z.string().optional(),
    }),
    run: (s, a) => {
      const u = s.sim.u;
      if (a.action === 'roster') return { crew: Object.values(u.crew) };
      const v = pick(s, a.vessel ?? (a.name ? u.vessels.find((x) => crewOf(x).includes(a.name))?.id : undefined)),
        who = crewOf(v);
      if (!who.length) fail(`Nobody is aboard ${v.name}.`);
      if (a.action === 'transfer') {
        if (!a.name) fail(`Name the crew member. Aboard: ${who.join(', ')}.`);
        const to = a.to_vessel ? pick(s, a.to_vessel) : v;
        if (to !== v && !fit(u, a.name)) fail(`${a.name} is too ill to leave the cabin.`);
        try {
          return { result: moveCrew(s.sim, v, a.name, to, a.to_part) };
        } catch (e) {
          return fail((e as Error).message);
        }
      }
      if (a.action === 'repair') {
        const w = a.to_vessel ? pick(s, a.to_vessel) : v,
          no = evaAllowed(u, v) ?? evaAllowed(u, w);
        if (no) fail(no);
        if (w !== v && (w.body !== v.body || len(sub(w.r, v.r)) > 60 || len(sub(w.v, v.v)) > 1))
          fail(
            `${w.name} is ${w.body === v.body ? len(sub(w.r, v.r)).toFixed(0) + ' m away at ' + len(sub(w.v, v.v)).toFixed(1) + ' m/s' : 'elsewhere'}; repair needs 60 m and 1 m/s.`,
          );
        const bad = w.parts.filter(known);
        if (!a.to_part) fail(`Give to_part. Known faults on ${w.name}: ${bad.map((p) => `${p.id} (${p.fault})`).join(', ') || 'none'}.`);
        const worker = a.name ?? who.find((n) => u.crew[n].role === 'engineer') ?? who[0];
        if (!who.includes(worker)) fail(`${worker} is not aboard ${v.name}. Aboard: ${who.join(', ')}.`);
        if (!fit(u, worker)) fail(`${worker} is too ill to go outside.`);
        const l = w.parts.filter((p) => p.id === a.to_part || p.id.startsWith(a.to_part + '#'));
        if (!l.length) fail(`No part '${a.to_part}' on ${w.name}.`);
        return { result: l.map((p) => repairPart(s.sim, worker, w, p)) };
      }
      if (!who.some((n) => fit(u, n))) fail('Everyone aboard is too ill for this.');
      if (a.action !== 'crew_report') {
        const why = evaAllowed(u, v);
        if (why) fail(why);
      }
      if (a.action === 'flag') {
        if (!v.ground) fail('Land first.');
        const k = 'flag:' + v.body;
        if (k in u.flags) return { result: 'A flag already stands here.' };
        u.flags[k] = u.ut;
        s.sim.event(v, 'flag', `${who[0]} planted a flag on ${bodyOf(u, v).name}.`);
        return { result: 'Flag planted.' };
      }
      return {
        result: sample(
          s.sim,
          v,
          a.action,
          v.parts.find((p) => p.crew.length)!,
        ),
      };
    },
  },
  transfer_resource: {
    desc: 'Move methalox, lh2, mono, xenon, ec, ore or supplies between two parts of one vessel (docked vessels count as one). Part names match all symmetric copies. Takes effect at once.',
    roles: [...F, 'engineer'],
    input: z.object({
      vessel: vessel.optional(),
      resource: z.enum(['methalox', 'lh2', 'mono', 'xenon', 'ec', 'ore', 'supplies']),
      from: z.string(),
      to: z.string(),
      amount: num.positive().optional().describe('kg (or charge units); default all that fits'),
    }),
    run: (s, a) => {
      const v = command(s, a.vessel),
        r = a.resource as Resource,
        get = (id: string): VPart[] => {
          const l = v.parts.filter((p) => p.id === id || p.id.startsWith(id + '#'));
          return l.length
            ? l
            : fail(
                `No part '${id}' on ${v.name}. Parts holding ${r}: ${
                  v.parts
                    .filter((p) => p.cap[r])
                    .map((p) => p.id)
                    .join(', ') || 'none'
                }.`,
              );
        };
      const from = get(a.from),
        to = get(a.to),
        have = from.reduce((n, p) => n + (p.res[r] ?? 0), 0),
        room = to.filter((p) => !from.includes(p)).reduce((n, p) => n + (p.cap[r] ?? 0) - (p.res[r] ?? 0), 0);
      if (!to.some((p) => p.cap[r])) fail(`'${a.to}' cannot hold ${r}.`);
      const move = Math.min(have, room, a.amount ?? Infinity);
      if (move <= 0) fail(have <= 0 ? `'${a.from}' holds no ${r}.` : `'${a.to}' is full.`);
      for (const p of from) if (p.res[r]) p.res[r] = p.res[r]! * (1 - move / have);
      for (const p of to) if (p.cap[r] && !from.includes(p)) p.res[r] = (p.res[r] ?? 0) + ((p.cap[r]! - (p.res[r] ?? 0)) * move) / room;
      s.sim.touch(v);
      s.sim.event(v, 'transfer', `${v.name}: moved ${move.toFixed(0)} of ${r} from ${a.from} to ${a.to}.`);
      return { moved: move, from_left: have - move, to_now: to.reduce((n, p) => n + (p.res[r] ?? 0), 0) };
    },
  },
};
