import { TOOLS } from './index.ts';
import { z } from 'zod';
import { crewOf, natural } from '../../core/vessel.ts';
import { MISSIONS, missionById } from '../../missions/library.ts';
import { missionOf } from '../../missions/registry.ts';
import { FAMILIES } from '../../scenarios/engine.ts';
import { report } from '../../missions/score.ts';
import { GUIDE } from '../guide.ts';
import { num, thin, fail, type Tool } from './shared.ts';

export const missionTools: Record<string, Tool> = {
  __proto__: null as never,
  list_missions: {
    desc: 'List available missions with difficulty tier, budget and time limit.',
    reads: true,
    input: z.object({}),
    run: () => ({
      missions: MISSIONS.map((m) => ({
        id: m.id,
        title: m.title,
        tier: m.tier,
        crewed: m.crewed,
        budget: m.budget,
        deadline: m.deadline,
        team: m.team,
        objectives: m.objectives.length,
      })),
      generated: Object.values(FAMILIES).map((f) => ({ id: f.id, title: f.title, tests: f.purpose, levels: '1-5' })),
    }),
  },
  start_mission: {
    desc: 'Start a mission, discarding the current one. realism: classic (nominal world), realistic (failures, weather, life support, radiation, load and engine limits, signal delay) or expert (realistic, but failures show only as deviating readings and must be diagnosed). assist sets which tools are allowed: manual, standard (default) or full. seed changes orbital phases of the star system.',
    roles: ['director'],
    input: z.object({
      mission: z.string(),
      assist: z.enum(['manual', 'standard', 'full']).optional(),
      seed: num.int().optional(),
      realism: z.enum(['classic', 'realistic', 'expert']).optional(),
      level: num.int().min(1).max(5).optional().describe('Difficulty of a generated scenario'),
      world: z.enum(['standard', 'shifted']).optional().describe('shifted: other bodies differ in mass and orbit'),
    }),
    run: (s, a) => {
      if (s.locked) fail(`This server is locked to mission '${s.sim.u.mission.id}'.`);
      if (!missionById(a.mission) && !FAMILIES[a.mission])
        fail(
          `No mission '${a.mission}'. Missions: ${MISSIONS.map((m) => m.id).join(', ')}. Generated scenarios (with level 1-5): ${Object.keys(FAMILIES).join(', ')}.`,
        );
      s.start(a.mission, a.assist ?? 'standard', a.seed ?? 1, a.realism ?? 'classic', { level: a.level, world: a.world });
      return TOOLS.get_briefing.run(s, {}, s.owner);
    },
  },
  get_briefing: {
    desc: 'Mission goal, objectives with points and completion, limits, hints, and resources used so far. Read this first.',
    reads: true,
    input: z.object({}),
    run: (s) => {
      const u = s.sim.u,
        m = u.mission,
        d = missionOf(u)!,
        r = report(s.sim);
      return {
        mission: d.id,
        title: d.title,
        brief: d.brief,
        assist: m.assist,
        realism: r.realism,
        seed: m.seed,
        ut: u.ut,
        deadline_ut: m.deadline,
        budget: m.budget,
        budget_left: m.budget - (u.spent - u.recovered),
        par:
          d.objectives.length && !d.measure
            ? { net_cost: d.par.cost, time: d.par.time, note: 'efficiency points reach their maximum at or below these' }
            : undefined,
        ...(r.scenario
          ? {
              scenario: `${r.scenario.family}, level ${r.scenario.level}, ${r.scenario.world} world`,
              scored_on: {
                quantity: r.scenario.label,
                unit: r.scenario.unit,
                now: r.scenario.value,
                scores_60: r.scenario.witness,
                scores_100: r.scenario.bound,
                scale: r.scenario.scale,
                note: 'More is better at any time before the deadline. 60 points equal a plain scripted solution. Call finish_mission when you cannot improve further. Each of your own crew lost costs 20. Requirements may change during the mission; a directive event says so when it happens.',
              },
              ...(m.issued?.length ? { directives: m.issued.map((x) => `UT ${x.ut.toFixed(0)}: ${x.text}`) } : {}),
              ...(d.massLimit ? { launch_mass_limit: d.massLimit } : {}),
              ...((m.padClosed ?? 0) > u.ut ? { pad_closed_until_ut: m.padClosed } : {}),
            }
          : {}),
        objectives: r.objectives,
        hints: d.hints,
        data: Object.keys(m.vars).length ? m.vars : undefined,
        vessels: u.vessels.filter((v) => v.kind === 'craft').map((v) => ({ id: v.id, name: v.name, body: v.body, crew: crewOf(v) })),
        finished: m.finished,
        failed: m.failed ?? undefined,
        next:
          !d.measure && r.objectives.length && r.objectives.every((o) => o.done)
            ? 'All objectives are done: call finish_mission.'
            : 'get_guide overview explains the simulator.',
      };
    },
  },
  get_guide: {
    desc: 'Reference manual. Topics: ' + Object.keys(GUIDE).join(', ') + '.',
    reads: true,
    input: z.object({ topic: z.enum(Object.keys(GUIDE) as [string, ...string[]]).optional() }),
    run: (s, a) => GUIDE[a.topic ?? 'overview'](s.sim.u),
  },
  finish_mission: {
    desc: 'End the mission and return the final score report. No further flight is possible in this mission afterwards.',
    roles: ['director'],
    input: z.object({ summary: z.string().max(2000).optional() }),
    run: (s) => {
      s.sim.u.mission.finished = true;
      return s.report();
    },
  },
  save_checkpoint: {
    inert: () => true,
    desc: 'Sandbox only: save the whole simulation under a name.',
    roles: ['director', 'pilot'],
    input: z.object({ name: z.string().max(40).optional() }),
    run: (s, a) => {
      if (s.sim.u.mission.id !== 'sandbox') fail('Checkpoints are available only in the sandbox; missions are flown once.');
      s.checkpoints.set(a.name ?? 'quick', JSON.stringify(s.sim.u));
      return { saved: a.name ?? 'quick', ut: s.sim.u.ut };
    },
  },
  load_checkpoint: {
    desc: 'Sandbox only: restore a saved simulation.',
    roles: ['director', 'pilot'],
    input: z.object({ name: z.string().max(40).optional() }),
    run: (s, a) => {
      if (s.sim.u.mission.id !== 'sandbox') fail('Checkpoints are available only in the sandbox.');
      const c =
        s.checkpoints.get(a.name ?? 'quick') ??
        fail(`No checkpoint '${a.name ?? 'quick'}'. Saved: ${[...s.checkpoints.keys()].join(', ') || 'none'}.`);
      s.restore(c);
      return { restored: a.name ?? 'quick', ut: s.sim.u.ut };
    },
  },
  simulate: {
    desc: 'Rehearse up to 12 tool calls on a copy of the mission without affecting it. The copy has no failures or flares, so real flights can differ. 12 rehearsals per mission. Example: {"steps":[{"tool":"stage"},{"tool":"advance","args":{"seconds":120}}]}',
    reads: true,
    roles: ['director', 'pilot', 'navigator', 'engineer'],
    input: z.object({
      steps: z
        .array(z.object({ tool: z.string(), args: z.record(z.string(), z.any()).optional() }).strict())
        .min(1)
        .max(12),
    }),
    run: (s, a, c) => {
      if (s.sim.u.mission.id !== 'sandbox' && s.rehearsals >= 12) fail('All 12 rehearsals for this mission are used.');
      for (const x of a.steps)
        if (
          !Object.hasOwn(TOOLS, x.tool) ||
          ['simulate', 'start_mission', 'finish_mission', 'save_checkpoint', 'load_checkpoint', 'post_message', 'go_no_go'].includes(x.tool)
        )
          fail(`'${x.tool}' cannot be rehearsed.`);
      if (
        a.steps.some(
          (x: { tool: string; args?: { seconds?: unknown } }) =>
            x.tool === 'advance' && x.args?.seconds !== undefined && !(Number(x.args.seconds) > 0),
        )
      )
        fail('advance needs positive seconds.');
      const span = a.steps.reduce(
        (n: number, x: { tool: string; args?: { seconds?: number } }) => n + (x.tool === 'advance' ? (x.args?.seconds ?? 86400) : 0),
        0,
      );
      if (span > 3e7) fail('Rehearsals are limited to 3e7 simulated seconds.');
      const copy = s.rehearsalCopy(),
        out: unknown[] = [];
      for (const x of a.steps) {
        const r = copy.call(x.tool, x.args ?? {}, { ...c, seen: Infinity });
        out.push({ tool: x.tool, ok: r.ok, result: r.data ? thin(structuredClone(r.data)) : r.text.slice(0, 2600) });
        if (!r.ok) break;
      }
      // A rehearsal that stops at its first step has shown nothing.
      if (copy.sim.u.ut > s.sim.u.ut || (out as { ok: boolean }[]).some((x) => x.ok)) s.rehearsals++;
      return {
        rehearsal: true,
        note: `Random part failures and solar flares are not rehearsed; the real flight may differ.${s.sim.u.realism.hidden ? ' The rehearsal starts from what the instruments show and treats undiagnosed parts as healthy.' : ''}${s.sim.u.vessels.some(natural) ? ' An asteroid nobody holds is rehearsed with an assumed mass, not its real one.' : ''}`,
        left: s.sim.u.mission.id === 'sandbox' ? 'unlimited' : 12 - s.rehearsals,
        steps: out,
      };
    },
  },
};
