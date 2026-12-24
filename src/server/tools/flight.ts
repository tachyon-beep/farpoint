import { z } from 'zod';
import { angleBetween, DEG, dot, len } from '../../core/vec.ts';
import { latLonDir } from '../../core/bodies.ts';
import { compile } from '../../core/expr.ts';
import { type Autopilot } from '../../core/types.ts';
import { resetFor, resetPart } from '../../core/hazards.ts';
import { isCause, kindOf } from '../../core/faults.ts';
import { shown, sight } from '../../core/instruments.ts';
import { def, massProps, topo, total } from '../../core/vessel.ts';
import { altitude, bodyOf, MODES, orbitOf, pitchHeading, relTarget, VARS } from '../../core/telemetry.ts';
import { nodeAim, act, setAttitude } from '../../core/guidance.ts';
import { cautions, lint, type Program } from '../../core/program.ts';
import { fireStage, separate, undock } from '../../core/structure.ts';
import { command, num, F, bodyBy, brief, vessel, known, fail, pick, N, suspicion, type Tool } from './shared.ts';

export const flightTools: Record<string, Tool> = {
  set_controls: {
    desc:
      'Set throttle (0-1), attitude mode, and RCS. Attitude modes: ' +
      MODES.join(', ') +
      '. pitch and heading (deg) select pitch_heading. Replaces any running program or autopilot.',
    roles: F,
    input: z.object({
      vessel: vessel.optional(),
      throttle: num.min(0).max(1).optional(),
      attitude: z.enum(MODES).optional(),
      pitch: num.min(-90).max(90).optional(),
      heading: num.optional(),
      rcs: z.boolean().optional(),
    }),
    run: (s, a) => {
      const v = command(s, a.vessel),
        u = s.sim.u,
        notes: string[] = [];
      if (a.pitch !== undefined || a.heading !== undefined || a.attitude === 'pitch_heading') {
        if (a.attitude && a.attitude !== 'pitch_heading') fail('Give either an attitude mode or pitch/heading, not both.');
        const now = v.att?.mode === 'pitch_heading' ? v.att : pitchHeading(v.r, sight(v));
        setAttitude(v, 'pitch_heading', { pitch: a.pitch ?? now.pitch, heading: a.heading ?? now.heading });
      } else if (a.attitude) {
        if (/target|dock/.test(a.attitude) && !v.target) fail(`'${a.attitude}' needs a target; call set_target first.`);
        if (a.attitude === 'dock' && !v.target?.port) fail("'dock' needs a target port; call set_target with port.");
        if (a.attitude === 'node') {
          setAttitude(v, 'node', { vec: nodeAim(u, v) ?? fail('No node planned.') });
        } else setAttitude(v, a.attitude, a.attitude === 'hold' ? { vec: sight(v) } : {});
      }
      if (v.ap) {
        notes.push(`Autopilot ${v.ap.kind} cancelled.`);
        v.ap = null;
        v.throttle = 0;
      }
      if (v.prog && !v.prog.done) {
        notes.push(
          `Program stopped${v.prog.src.triggers?.length ? `, and its ${v.prog.src.triggers.length} trigger(s) with it: ${v.prog.src.triggers.map((t) => `${t.when} -> ${[t.do].flat().join('+')}`).join('; ')}. Upload again if parachutes or other safety actions depended on them` : ''}.`,
        );
        v.prog.done = true;
      }
      if (a.throttle !== undefined) v.throttle = a.throttle;
      if (a.rcs !== undefined) v.rcs = a.rcs;
      if (a.throttle && !topo(v).engines.some((e) => e.on)) notes.push('No engine is ignited yet: fire a stage.');
      s.sim.touch(v);
      return { throttle: v.throttle, attitude: v.att?.mode ?? 'free', rcs: v.rcs, notes: notes.length ? notes : undefined };
    },
  },
  stage: {
    desc: 'Fire the next stage.',
    roles: F,
    input: z.object({ vessel: vessel.optional() }),
    run: (s, a) => {
      const v = command(s, a.vessel);
      if (!v.stages.length) fail('No stages left.');
      return {
        result: fireStage(s.sim, v),
        next_stage: v.stages[0] ?? null,
        vessels: s.sim.u.vessels.filter((x) => x.kind === 'craft').map((x) => `${x.id} ${x.name}`),
      };
    },
  },
  part_action: {
    desc: 'Operate parts. Actions: legs_down, legs_up, solar_open, solar_close, antennas, chutes (arm all, or only part), cut_chutes, rcs_on, rcs_off, self_right; with part: reset (power cycle a failed antenna, panel, wheel or instrument; one try; in expert realism state the suspected fault), activate, shutdown (engine, fuel cell, drill, refinery), deploy, retract, separate (decoupler), undock (port), limit (with value 0-1).',
    roles: [...F, 'engineer'],
    input: z.object({
      vessel: vessel.optional(),
      action: z.string(),
      part: z.string().optional(),
      value: num.optional(),
      suspect: z.string().optional().describe('reset in expert realism: suspected fault, see get_guide diagnosis'),
    }),
    run: (s, a) => {
      const v = a.action === 'antennas' ? pick(s, a.vessel) : command(s, a.vessel, a.action === 'reset'),
        ps = a.part ? v.parts.filter((p) => p.id === a.part || p.id.startsWith(a.part + '#')) : [];
      const need = (f: (p: (typeof ps)[number]) => unknown, what: string): typeof ps => {
        if (!a.part) fail(`${a.action} needs part.`);
        const l = ps.filter(f);
        return l.length ? l : fail(ps.length ? `'${a.part}' is not ${what}.` : `No part '${a.part}' on ${v.name}.`);
      };
      switch (a.action) {
        case 'activate':
          for (const p of need((q) => {
            const d = def(q);
            return d.engine || d.gen?.fuel || d.drill || d.refine;
          }, 'an engine, fuel cell, drill or refinery')) {
            if (p.fault === 'shutdown' && def(p).engine) fail(`${p.id} has failed and does not start; only a repair can bring it back.`);
            if (def(p).drill && !p.dep) {
              p.dep = 1;
              v.rev++;
            }
            act(s.sim, v, 'activate:' + p.id);
          }
          break;
        case 'shutdown':
          for (const p of need((q) => {
            const d = def(q);
            return (d.engine && d.engine.fuel !== 'solid') || d.gen?.fuel || d.drill || d.refine;
          }, 'something that can be shut down'))
            p.on = false;
          break;
        case 'deploy':
        case 'retract':
          for (const p of need((q) => def(q).deploys, 'deployable')) p.dep = a.action === 'deploy' ? 1 : 0;
          v.rev++;
          break;
        case 'reset':
          if (s.sim.u.realism.hidden) {
            if (s.sim.u.mission.sealed) fail('A rehearsal cannot include repairs: undiagnosed parts are treated as healthy there.');
            const l = need(() => true, 'a part');
            if (l.length > 1) fail(`Name one part: ${l.map((p) => p.id).join(', ')}.`);
            const why = suspicion(l[0], a.suspect);
            if (isCause(why) && !kindOf(why).reset) fail(`A power cycle cannot cure ${why}; crew must repair it outside.`);
            return { result: resetFor(s.sim, v, l[0], why) };
          }
          return {
            result: need(known, 'a part with a known fault')
              .map((p) => resetPart(s.sim, v, p))
              .join(' '),
          };
        case 'separate':
          separate(s.sim, v, need((q) => def(q).decouple, 'a decoupler or fairing')[0]);
          break;
        case 'limit':
          if (!(a.value >= 0 && a.value <= 1)) fail('limit needs value from 0 to 1.');
          for (const p of need(
            (q) => def(q).engine && !(def(q).engine!.fuel === 'solid' && q.on),
            'an engine whose thrust can be limited (a burning solid motor cannot)',
          ))
            p.limit = a.value;
          break;
        case 'undock': {
          const docked = v.parts.filter((p) => p.dock),
            p =
              docked.find((q) => !a.part || q.id === a.part || q.dock!.other === a.part) ??
              fail(
                `No docked port${a.part ? ` '${a.part}'` : ''} on ${v.name}. Docked ports: ${docked.map((q) => q.id).join(', ') || 'none'}.`,
              ),
            n = undock(s.sim, v, p.id);
          return { result: `Undocked. Vessels are now ${v.id} (${v.name}) and ${n.id} (${n.name}), drifting apart slowly.` };
        }
        case 'self_right': {
          const g = v.ground;
          if (!g?.tipped) return fail(`${v.name} is not tipped over.`);
          const torque = v.parts.reduce((x, p) => x + (def(p).torque ?? 0), 0),
            b = bodyOf(s.sim.u, v),
            need1 = (massProps(v).m * b.mu * topo(v).maxR) / dot(v.r, v.r);
          if (torque < need1)
            fail(`Reaction wheels give ${(torque / 1000).toFixed(1)} kN m but ${(need1 / 1000).toFixed(1)} is needed to stand up.`);
          g.tipped = false;
          g.rad += massProps(v).com[2] - topo(v).bottomZ - topo(v).maxR;
          s.sim.level(v);
          break;
        }
        default:
          if (a.action === 'chutes' && a.part) {
            for (const p of need((q) => def(q).chute && q.dep === 0, 'a packed parachute')) {
              p.used = true;
              v.rev++;
            }
            break;
          }
          if (
            !['legs_down', 'legs_up', 'solar_open', 'solar_close', 'antennas', 'chutes', 'cut_chutes', 'rcs_on', 'rcs_off'].includes(
              a.action,
            )
          )
            fail(
              `Unknown action '${a.action}'. Actions: legs_down, legs_up, solar_open, solar_close, antennas, chutes, cut_chutes, rcs_on, rcs_off, self_right; with part: reset (power cycle a failed antenna, panel, wheel or instrument; one try), activate, shutdown, deploy, retract, separate, undock, limit.`,
            );
          act(s.sim, v, a.action);
      }
      s.sim.touch(v);
      return { result: `${a.action}${a.part ? ' ' + a.part : ''} done.` };
    },
  },
  translate: {
    desc: 'Change velocity with RCS along vessel axes, m/s: forward (nose), right, up. Needs RCS thrusters, monopropellant and rcs on; takes effect during advance.',
    roles: F,
    input: z.object({
      vessel: vessel.optional(),
      forward: num.min(-50).max(50).optional(),
      right: num.min(-50).max(50).optional(),
      up: num.min(-50).max(50).optional(),
    }),
    run: (s, a) => {
      const v = command(s, a.vessel),
        n = v.parts.filter((p) => def(p).rcs).length;
      if (!n) fail(`${v.name} has no RCS thrusters.`);
      if (total(v, 'mono') <= 0) fail('No monopropellant left.');
      if (v.ground) fail('RCS translation is for vessels in flight.');
      v.rcs = true;
      v.push = [a.right ?? 0, a.up ?? 0, a.forward ?? 0];
      s.sim.touch(v);
      return {
        queued: { forward: a.forward ?? 0, right: a.right ?? 0, up: a.up ?? 0 },
        seconds: (len(v.push) * massProps(shown(v)).m) / (n * 500),
        mono: total(v, 'mono'),
      };
    },
  },
  set_target: {
    desc: 'Set the target vessel or body for target attitudes, telemetry, rendezvous and docking. port selects a docking port on a target vessel (default: its first free one). Omit target to clear.',
    roles: N,
    input: z.object({ vessel: vessel.optional(), target: z.string().optional(), port: z.string().optional() }),
    run: (s, a) => {
      const p = pick(s, a.vessel),
        v = p.ap || (p.att && /target|dock/.test(p.att.mode)) ? command(s, a.vessel) : p,
        u = s.sim.u;
      if (!a.target) {
        v.target = null;
        return { target: null };
      }
      const b = bodyBy(s, a.target),
        o = s.sim.find(a.target);
      if (o === v) fail('A vessel cannot target itself.');
      if (o) {
        const free = o.parts.filter((p) => def(p).port && !p.dock && !o.parts.some((q) => q.dock?.other === p.id)),
          port = a.port ?? free[0]?.id;
        if (a.port && !free.some((p) => p.id === a.port))
          fail(`No free port '${a.port}' on ${o.name}. Free ports: ${free.map((p) => p.id).join(', ') || 'none'}.`);
        v.target = { kind: 'vessel', id: o.id, port };
      } else if (b) v.target = { kind: 'body', id: b.id };
      else fail(`No vessel or body '${a.target}'.`);
      return { target: v.target, distance: len(relTarget(u, v)!.r) };
    },
  },
  upload_program: {
    desc: 'Upload a flight program (phases with throttle/steering expressions and end conditions, plus triggers) that runs every tick, even without a radio link. See get_guide programs. Omit program to clear. Nothing happens until advance.',
    roles: F,
    input: z.object({ vessel: vessel.optional(), program: z.union([z.record(z.string(), z.any()), z.string()]).optional() }),
    run: (s, a) => {
      const v = command(s, a.vessel);
      let p = a.program;
      if (typeof p === 'string') {
        try {
          p = JSON.parse(p);
        } catch (e) {
          fail(`program is not valid JSON: ${(e as Error).message}`);
        }
      }
      if (!p) {
        v.prog = null;
        return { program: null, note: `Throttle stays at ${v.throttle}.` };
      }
      const errs = lint(p as Program, v, s.sim.u.mission.assist);
      if (errs.length) fail('Program rejected:\n- ' + errs.slice(0, 12).join('\n- '));
      if (v.ap) {
        v.ap = null;
        v.throttle = 0;
      }
      v.prog = { src: p as Program, phase: 0, tPhase: -1, fired: ((p as Program).triggers ?? []).map(() => -1), vars: {}, done: false };
      s.sim.touch(v);
      return {
        accepted: true,
        ...((w) => (w.length ? { warnings: w } : {}))(cautions(p as Program, v)),
        phases: (p as Program).phases.map((x, i) => x.name ?? `phase ${i}`),
        triggers: (p as Program).triggers?.length ?? 0,
        next: 'advance to run it',
      };
    },
  },
  advance: {
    desc: "Move simulated time forward for ALL vessels: by seconds, and/or until an expression on the chosen vessel becomes true (for example 'altitude > 70000', 'eta_periapsis < 60', 'landed == 1'). Stops early on important events unless stop_on is 'failures' or 'none'. samples returns about that many telemetry rows, spread over the time actually flown.",
    roles: F,
    input: z.object({
      seconds: num.positive().optional().describe('Duration, or maximum when until is given (default 1 day with until)'),
      until: z.string().optional(),
      vessel: vessel.optional(),
      stop_on: z.enum(['all', 'failures', 'none']).optional(),
      samples: num.int().min(1).max(60).optional(),
      override: z.boolean().optional().describe('Divided teams: do not wait for members who are not ready'),
      fields: z.array(z.string()).max(12).optional().describe('Variables to sample'),
    }),
    run: (s, a, c) => {
      const u = s.sim.u,
        list = u.vessels.filter((v) => v.kind === 'craft');
      if (a.seconds === undefined && !a.until) fail('Give seconds, until, or both.');
      if (a.seconds > 3e8) fail('seconds is limited to 3e8 per call.');
      // Waiting for a date needs no vessel.
      const date = !list.length && /^\s*ut\s*>=?\s*([\d.e+]+)\s*$/i.exec(a.until ?? '');
      if (date) {
        a.seconds = Math.min(a.seconds ?? 3e8, Number(date[1]) - u.ut);
        a.until = undefined;
        if (!(a.seconds > 0)) fail('That time has passed.');
      }
      const v = a.vessel !== undefined || a.until || a.samples ? pick(s, a.vessel) : list.length === 1 ? list[0] : undefined;
      if (a.until) {
        for (const n of compile(a.until).names)
          if (!(n in VARS) && !(v?.prog && n in v.prog.vars)) fail(`Unknown variable '${n}'. Variables: ${Object.keys(VARS).join(', ')}.`);
      }
      const fields: string[] =
        a.fields ?? s.common(c.role, ['altitude', 'surface_speed', 'vertical_speed', 'pitch', 'q', 'apoapsis', 'periapsis']);
      for (const f of fields) if (!(f in VARS)) fail(`Unknown field '${f}'. Fields: ${Object.keys(VARS).join(', ')}.`);
      s.sim.onSample = (row, x) => {
        for (const f of fields) row[f] = VARS[f][1](u, x);
      };
      const r = s.sim.advance(a.seconds ?? 86400, { until: a.until, vessel: v, stop: a.stop_on, samples: a.samples }),
        ev = r.events.filter((e) => e.type !== 'program' || r.events.length < 25);
      return {
        reason: r.reason,
        ut: r.to,
        elapsed: r.to - r.from,
        events: (ev.length > 40
          ? [...ev.slice(0, 10), { ut: 0, type: 'omitted', msg: `${ev.length - 40} events omitted; see get_events` }, ...ev.slice(-30)]
          : ev
        ).map((e) => `[${e.ut.toFixed(1)}] ${e.type}: ${e.msg}`),
        ...(r.samples.length
          ? {
              samples: [
                ['ut', ...fields].join(','),
                ...r.samples.map((x) =>
                  ['ut', ...fields]
                    .map((f) => (!Number.isFinite(x[f]) ? '' : f === 'ut' ? +x[f].toFixed(1) : +x[f].toPrecision(5)))
                    .join(','),
                ),
              ],
            }
          : {}),
        ...(v
          ? s.sim.u.vessels.some((x) => x.id === v.id)
            ? { vessel: brief(s, s.sim.find(v.id)!) }
            : { vessel: `${v.id} no longer exists` }
          : { vessels: u.vessels.filter((x) => x.kind === 'craft').map((x) => brief(s, x)) }),
      };
    },
  },
  autopilot: {
    desc: 'Engage an autopilot, then advance. mode: ascent (altitude m, inclination deg), land (optional latitude, longitude; deorbits first), rendezvous (to within 90 m of the target vessel), match (cancel velocity relative to target), dock (needs RCS and target port), off.',
    assist: 'full',
    roles: F,
    input: z.object({
      vessel: vessel.optional(),
      mode: z.enum(['ascent', 'land', 'rendezvous', 'match', 'dock', 'off']),
      altitude: num.positive().optional(),
      inclination: num.min(0).max(180).optional(),
      latitude: num.min(-90).max(90).optional(),
      longitude: num.min(-180).max(180).optional(),
      within: num.positive().optional().describe('rendezvous: latest arrival, s from now'),
    }),
    run: (s, a) => {
      const v = command(s, a.vessel),
        u = s.sim.u,
        b = bodyOf(u, v);
      if (a.mode === 'off') {
        v.ap = null;
        v.throttle = 0;
        return { autopilot: 'off' };
      }
      const ap: Autopilot = { kind: a.mode, phase: 'start', data: {}, autoStage: true };
      if (a.mode === 'ascent') {
        if (v.ground?.tipped) fail(`${v.name} is tipped over and cannot take off; try part_action self_right.`);
        if (!v.ground && altitude(u, v) > (b.atm?.height ?? b.relief) * 0.5) fail('Ascent starts from the surface.');
        const alt = a.altitude ?? (b.atm ? b.atm.height + 15000 : b.relief + 10000),
          low = b.atm ? b.atm.height + 2000 : b.relief * 0.5;
        if (alt < low) fail(`altitude must exceed ${low} m at ${b.name}.`);
        if (Math.abs(s.sim.where(v).lat) > (a.inclination ?? 180) + 0.01) fail('Inclination cannot be below the launch latitude.');
        ap.phase = 'climb';
        ap.data = { apo: alt, inc: (a.inclination ?? Math.abs(s.sim.where(v).lat)) * DEG };
      } else if (v.ground) fail('Vessel is on the surface.');
      if (a.mode === 'land') {
        if (!b.surface) fail(`${b.name} has no surface.`);
        if (orbitOf(u, v).ecc >= 1 && orbitOf(u, v).pe > b.radius + (b.atm?.height ?? 0)) fail('Capture into orbit first.');
        ap.data = { lat: a.latitude ?? NaN, lon: a.longitude ?? NaN };
        if (a.latitude !== undefined && a.longitude === undefined) fail('Give both latitude and longitude.');
      }
      if (['rendezvous', 'match', 'dock'].includes(a.mode)) {
        const o =
          v.target?.kind === 'vessel' ? u.vessels.find((x) => x.id === v.target!.id)! : fail('Target a vessel first with set_target.');
        if (o.body !== v.body || o.ground) fail(`${o.name} is not in flight in the same sphere of influence.`);
        if (a.mode === 'rendezvous') {
          ap.phase = 'plan';
          if (a.within) ap.data.within = a.within;
        }
        if (a.mode === 'dock') {
          const goal = o.parts.find((q) => q.id === v.target!.port) ?? fail('The target has no free docking port.');
          const mine = v.parts.find((p) => def(p).port && !p.dock && def(p).port === def(goal).port);
          if (!mine) return fail('This vessel has no free port of matching size.');
          if (len(relTarget(u, v)!.r) > 1000) fail('Rendezvous to within 1 km first.');
          if (!v.parts.some((p) => def(p).rcs)) fail('Docking needs RCS thrusters.');
          ap.note = mine.id;
        }
      }
      if (v.prog && !v.prog.done) v.prog.done = true;
      v.ap = ap;
      s.sim.touch(v);
      return { autopilot: a.mode, next: 'advance; it stops when the autopilot finishes or fails' };
    },
  },
  drive: {
    desc: 'Drive a landed vessel with at least three rover wheels to a latitude and longitude. Progress happens during advance.',
    roles: F,
    input: z.object({
      vessel: vessel.optional(),
      latitude: num.min(-90).max(90).optional(),
      longitude: num.min(-180).max(180).optional(),
      speed: num.positive().optional(),
    }),
    run: (s, a) => {
      const v = command(s, a.vessel),
        w = v.parts.filter((p) => def(p).wheel);
      if (a.latitude === undefined || a.longitude === undefined) {
        v.drive = null;
        return { driving: false };
      }
      if (w.length < 3) fail('Driving needs at least three rover wheels.');
      if (!v.ground || v.ground.splash || v.ground.tipped) fail('The rover must be upright on land.');
      const speed = Math.min(a.speed ?? 12, 12);
      v.drive = { lat: a.latitude, lon: a.longitude, speed };
      const d = angleBetween(v.ground!.dir, latLonDir(a.latitude, a.longitude)) * bodyOf(s.sim.u, v).radius;
      return { distance: d, eta: d / speed, energy_needed: (d / speed) * 1.5, charge: total(shown(v), 'ec') };
    },
  },
};
