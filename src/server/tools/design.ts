import { z } from 'zod';
import { PARTS } from '../../core/parts.ts';
import { missionOf } from '../../missions/registry.ts';
import { check, costOf } from '../../core/design.ts';
import { STOCK } from '../../core/stock.ts';
import { type Grade, GRADES } from '../../core/hazards.ts';
import { lockedParts, lockOf } from '../../missions/campaign.ts';
import { recover } from '../../core/operations.ts';
import { num, designInput, reportOf, load, vessel, fail, E, pick, jet, type Tool, info } from './shared.ts';

export const designTools: Record<string, Tool> = {
  list_parts: {
    desc: 'Part catalogue. Give category (command, tank, engine, booster, structure, aero, thermal, recovery, landing, power, control, comms, science, docking, industry, crew) or part ids for full data; with neither, a one-line index.',
    reads: true,
    input: z.object({ category: z.string().optional(), parts: z.array(z.string()).optional() }),
    run: (s, a) => {
      const all = Object.values(PARTS).filter((p) => !p.hidden),
        cats = [...new Set(all.map((p) => p.cat))];
      if (a.parts) return { parts: a.parts.map((id: string) => (PARTS[id] ? info(PARTS[id]) : { id, error: 'unknown part' })) };
      if (!a.category)
        return all
          .map(
            (p) =>
              `${p.id} [${p.cat}] ${p.mass} kg, ${p.cost} funds, d${p.d}: ${p.desc}${p.engine ? `; ${p.engine.thrust / 1000} kN vac, isp ${p.engine.ispVac} vac / ${p.engine.ispAsl} sea level, ${p.engine.fuel}${p.res?.solid ? ` ${p.res.solid} kg` : ''}` : ''}${lockOf(s.sim.u, p.id) ? ` [locked: research ${lockOf(s.sim.u, p.id)}]` : ''}${p.torque && p.cat === 'command' ? `; torque ${p.torque / 1000} kN m` : ''}`,
          )
          .join('\n');
      const l = all.filter((p) => p.cat === a.category);
      return l.length ? { parts: l.map(info) } : fail(`No category '${a.category}'. Categories: ${cats.join(', ')}.`);
    },
  },
  list_designs: {
    desc: 'List stock and saved designs, or return one design in full (JSON you can edit) with name.',
    reads: true,
    input: z.object({ name: z.string().optional() }),
    run: (s, a) => {
      if (a.name) {
        const d = load(s, a.name);
        return { design: d, report: reportOf(d, undefined, s.sim.u) };
      }
      return {
        designs: [...s.designs, ...STOCK].map((d) => {
          const r = check(d);
          return {
            name: d.name,
            description: d.description,
            mass: r.summary?.mass,
            cost: r.summary?.cost,
            dv: r.summary?.dvVacTotal,
            crew: r.summary?.crewCapacity,
          };
        }),
      };
    },
  },
  check_design: {
    inert: () => true,
    desc: 'Validate a design and report mass, cost, stability and per-stage delta-v, thrust-to-weight and burn time. Free and unlimited. crew is the head count assumed for mass (90 kg each; default as in launch). Set save to keep it by name.',
    roles: [...E, 'navigator', 'pilot', 'scientist'],
    input: z.object({ design: designInput, crew: num.int().min(0).max(20).optional(), save: z.boolean().optional() }),
    run: (s, a) => {
      const d = load(s, a.design),
        r = reportOf(d, a.crew, s.sim.u);
      if (a.save && r.ok) {
        if (STOCK.some((x) => x.name.toLowerCase() === d.name.toLowerCase()))
          fail(`'${d.name}' is a stock design name; choose another name.`);
        s.designs = [d, ...s.designs.filter((x) => x.name !== d.name)];
      }
      return { ...r, saved: !!a.save && r.ok };
    },
  },
  launch: {
    desc: 'Build a design and place it on the launch pad at latitude 0, longitude 0 (engines off; fire the first stage to go). crew is a head count or list of names; default fills no seats for vessels with a probe core, otherwise one seat.',
    roles: E,
    input: z.object({
      design: designInput,
      crew: z.union([num.int().min(0), z.array(z.string())]).optional(),
      name: z.string().max(60).optional(),
      quality: z.enum(['standard', 'high']).optional().describe('high: parts cost 40% more and fail a quarter as often'),
    }),
    run: (s, a) => {
      const u = s.sim.u,
        d = load(s, a.design),
        c = check(d),
        grade = (a.quality ?? 'standard') as Grade;
      if (!c.ok || !c.craft) return fail('Design rejected: ' + c.errors.join(' '));
      if (u.vessels.some((v) => v.ground && v.launched === null))
        fail(`The pad is occupied by ${u.vessels.find((v) => v.ground && v.launched === null)!.id}. Launch it or recover_vessel it first.`);
      const locked = lockedParts(u, c.craft);
      if (locked.length) fail(`Locked parts: ${locked.join(', ')}. See the research tool.`);
      if (missionOf(u)?.grounded) fail('Nothing can be launched in this mission.');
      const limit = missionOf(u)?.massLimit;
      if (limit && c.summary!.mass > limit)
        fail(`${d.name} weighs ${c.summary!.mass.toFixed(0)} kg; this mission allows ${limit} kg on the pad.`);
      if ((u.mission.padClosed ?? 0) > u.ut) fail(`The launch pad is closed until UT ${u.mission.padClosed!.toFixed(0)}.`);
      const cost = costOf(c.craft) * GRADES[grade].cost,
        left = u.mission.budget - (u.spent - u.recovered);
      if (cost > left) fail(`${d.name} costs ${cost.toFixed(0)} but only ${left.toFixed(0)} funds remain.`);
      const free = Object.values(u.crew)
          .filter((x) => !x.guest && (x.status === 'available' || x.status === 'recovered'))
          .map((x) => x.name),
        seatN = c.summary!.crewCapacity;
      const crew = Array.isArray(a.crew) ? a.crew : free.slice(0, a.crew ?? (c.summary!.uncrewedControl ? 0 : Math.min(1, seatN)));
      if (new Set(crew).size !== crew.length) fail('Each crew member can be named only once.');
      for (const n of crew) if (!free.includes(n)) fail(`${n} is not available. Available crew: ${free.join(', ')}.`);
      if (crew.length > seatN) fail(`${crew.length} crew but only ${seatN} seats.`);
      if (!crew.length && !c.summary!.uncrewedControl) fail('This vessel has no probe core, so it needs at least one crew member.');
      const base = a.name ?? d.name;
      let title = base;
      for (let i = 2; u.vessels.some((x) => x.name.toLowerCase() === title.toLowerCase()); i++) title = `${base} ${i}`;
      const v = s.sim.launch(c.craft, title, crew, cost, grade);
      return {
        vessel: v.id,
        name: v.name,
        cost,
        budget_left: left - cost,
        crew: crew.map((n: string) => `${n} (${u.crew[n].role})`),
        ...(u.realism.winds ? { wind_aloft: jet(s) } : {}),
        stages: v.stages,
        warnings: c.warnings,
        next: 'Set attitude and throttle then stage, or upload_program, then advance.',
      };
    },
  },
  recover_vessel: {
    desc: 'Recover a vessel landed or splashed down on Tellus: returns crew, stored science at full value and part of its cost.',
    roles: ['director', 'pilot', 'engineer'],
    input: z.object({ vessel: vessel.optional() }),
    run: (s, a) => {
      try {
        return { result: recover(s.sim, pick(s, a.vessel)) };
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  },
};
