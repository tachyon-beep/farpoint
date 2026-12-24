import { z } from 'zod';
import { add, DEG } from '../../core/vec.ts';
import { type Node } from '../../core/types.ts';
import { topo } from '../../core/vessel.ts';
import { bodyOf } from '../../core/telemetry.ts';
import { burnTime, nodeVector, startNode } from '../../core/guidance.ts';
import { nextEvent } from '../../core/predict.ts';
import { closestApproach, conicOf, nodeDv, optimise, planIntercept, planManeuver, planTransfer } from '../../core/planner.ts';
import {
  command,
  num,
  path,
  F,
  bodyBy,
  km,
  vessel,
  placeNode,
  fail,
  pilotPlan,
  pick,
  soon,
  afterNodes,
  closed,
  N,
  type Tool,
} from './shared.ts';

export const planningTools: Record<string, Tool> = {
  add_node: {
    desc: 'Plan an impulsive burn at universal time ut (or eta seconds from now) with prograde, normal and radial (outward) delta-v in m/s. Returns the predicted trajectory.',
    roles: N,
    input: z.object({
      vessel: vessel.optional(),
      ut: num.optional(),
      eta: num.optional(),
      prograde: num.optional(),
      normal: num.optional(),
      radial: num.optional(),
    }),
    run: (s, a) => {
      const v = pick(s, a.vessel),
        u = s.sim.u,
        ut = a.ut ?? (a.eta !== undefined ? u.ut + a.eta : fail('Give ut or eta.'));
      closed(v);
      soon(s, ut, 'ut');
      if (ut <= u.ut) fail(`ut ${ut} is in the past; now is ${u.ut.toFixed(1)}.`);
      return pilotPlan(s, v, { ut, prograde: a.prograde ?? 0, normal: a.normal ?? 0, radial: a.radial ?? 0 }, true, {});
    },
  },
  remove_nodes: {
    desc: 'Remove one node by id, or all nodes.',
    roles: N,
    input: z.object({ vessel: vessel.optional(), id: num.optional() }),
    run: (s, a) => {
      const armed = pick(s, a.vessel).ap?.kind === 'node',
        v = armed ? command(s, a.vessel) : pick(s, a.vessel),
        n = v.nodes.length;
      if (armed && !['director', 'pilot'].includes(s.role))
        fail('A burn is armed on this vessel; only the pilot or director may cancel it.');
      v.nodes = a.id === undefined ? [] : v.nodes.filter((x) => x.id !== a.id);
      if (v.ap?.kind === 'node') {
        v.ap = null;
        v.throttle = 0;
      }
      return { removed: n - v.nodes.length, nodes: v.nodes };
    },
  },
  execute_node: {
    desc: 'Arm automatic execution of the next node: points the vessel, burns centred on the node time, stages when needed. Then call advance.',
    assist: 'standard',
    roles: F,
    input: z.object({ vessel: vessel.optional(), autostage: z.boolean().optional() }),
    run: (s, a) => {
      const v = command(s, a.vessel);
      if (!v.nodes.length) fail('No node planned.');
      if (v.ground) fail('Vessel is on the surface.');
      if (!topo(v).engines.some((e) => e.on) && a.autostage === false) fail('No engine is ignited.');
      if (v.prog && !v.prog.done) v.prog.done = true;
      const bt = burnTime(v, nodeDv(v.nodes[0])),
        msg = startNode(s.sim, v);
      if (a.autostage === false) v.ap!.autoStage = false;
      return {
        armed: msg,
        ...(bt.ok ? {} : { dv_warning: `Needs ${nodeDv(v.nodes[0]).toFixed(0)} m/s but only ${bt.available.toFixed(0)} m/s is aboard.` }),
        next: 'advance; it stops when the burn completes',
      };
    },
  },
  plan_transfer: {
    desc: 'Find an efficient transfer burn from the current closed orbit to a moon, a sibling planet or moon, or back to the parent body, arriving at the given periapsis altitude. Adds the node unless add is false.',
    assist: 'standard',
    roles: N,
    input: z.object({
      vessel: vessel.optional(),
      target: z.string(),
      periapsis: num.describe('Arrival periapsis altitude, m'),
      after_ut: num.optional(),
      max_wait: num.positive().optional().describe('Search window length, s'),
      add: z.boolean().optional(),
    }),
    run: (s, a) => {
      const v = pick(s, a.vessel);
      closed(v);
      if (v.nodes.length) fail('Remove existing nodes first (remove_nodes); the search starts from the current orbit.');
      if (!bodyBy(s, a.target) && s.sim.find(a.target)) fail(`'${a.target}' is a vessel: use set_target and plan_rendezvous.`);
      const p = planTransfer(s.sim.u, v, (bodyBy(s, a.target) ?? fail(`No body '${a.target}'.`)).id, a.periapsis, {
        after: a.after_ut === undefined ? undefined : soon(s, a.after_ut, 'after_ut'),
        maxWait: a.max_wait,
        before: s.sim.u.mission.deadline || undefined,
      });
      if (typeof p === 'string') return fail(p);
      const { node, dv, predicted, ...rest } = p;
      void dv;
      return pilotPlan(s, v, node, a.add !== false, {
        ...rest,
        ...(s.sim.u.mission.deadline && rest.arrives > s.sim.u.mission.deadline
          ? { warning: `Arrives after the mission deadline (UT ${s.sim.u.mission.deadline}).` }
          : {}),
        predicted_arrival: predicted
          ? {
              periapsis_km: km(predicted.periapsis),
              inclination: predicted.inclination,
              ...(predicted.inclination > 90
                ? { note: 'arrives retrograde; run optimize_node with inclination 0 for a prograde arrival' }
                : {}),
            }
          : 'no encounter predicted; refine with optimize_node',
      });
    },
  },
  plan_maneuver: {
    desc: 'Compute a single burn that changes the current orbit (after any planned nodes). kind: circularize, set_apoapsis, set_periapsis (value: altitude m), set_period (s), set_inclination (deg), match_plane (with the target). at: apoapsis, periapsis, now, altitude:<m>, ut:<s>; plane changes choose the best crossing themselves.',
    assist: 'standard',
    roles: N,
    input: z.object({
      vessel: vessel.optional(),
      kind: z.enum(['circularize', 'set_apoapsis', 'set_periapsis', 'set_inclination', 'match_plane', 'set_period']),
      at: z.string().optional(),
      value: num.optional(),
      add: z.boolean().optional(),
    }),
    run: (s, a) => {
      const v = pick(s, a.vessel);
      closed(v);
      const at = a.at ?? (a.kind === 'set_apoapsis' ? 'periapsis' : a.kind === 'set_periapsis' ? 'apoapsis' : 'now'),
        n = planManeuver(s.sim.u, v, afterNodes(s, v), a.kind, at, a.value);
      return typeof n === 'string' ? fail(n) : pilotPlan(s, v, n, a.add !== false, {});
    },
  },
  plan_rendezvous: {
    desc: 'Plan the first burn of a cheap two-burn intercept with the target vessel in the same sphere of influence. The second burn (matching speed) is made at arrival.',
    assist: 'standard',
    roles: N,
    input: z.object({
      vessel: vessel.optional(),
      within: num.positive().optional().describe('Latest arrival, s from now'),
      add: z.boolean().optional(),
    }),
    run: (s, a) => {
      const v = pick(s, a.vessel),
        u = s.sim.u;
      closed(v);
      const o =
        v.target?.kind === 'vessel' ? u.vessels.find((x) => x.id === v.target!.id)! : fail('Target a vessel first with set_target.');
      if (o.body !== v.body) fail(`${o.name} is near ${o.body}, not ${v.body}.`);
      if (o.ground) fail(`${o.name} is on the surface; land near it instead.`);
      if (v.nodes.length) fail('Remove existing nodes first.');
      const p = planIntercept(u, v, o, a.within);
      if (!p)
        return fail(
          `No intercept found${a.within ? ` arriving within ${a.within} s; allow more time` : ''}. The target must be in a closed orbit and the transfer must stay clear of the surface.`,
        );
      const c = nodeVector(bodyOf(u, v).mu, v.r, v.v, u.ut, p.node),
        pass = closestApproach(u, v, o, (p.arrive - p.node.ut) * 1.3, { body: v.body, t: p.node.ut, r: c.r, v: add(c.v, c.dv) });
      return pilotPlan(s, v, p.node, a.add !== false, {
        arrival_ut: p.arrive,
        match_speed_dv: p.dv2,
        ...((e) =>
          (e.type === 'air' || e.type === 'impact') && e.t - p.arrive < 21549
            ? { warning: `The target meets ${o.body} at UT ${e.t.toFixed(0)}. Use within for an earlier arrival.` }
            : {})(nextEvent(u.sys, conicOf(u, o), true)),
        predicted_miss: pass.dist,
        note: 'A real burn misses by more; read target.closest_approach in get_status afterwards.',
      });
    },
  },
  optimize_node: {
    desc: 'Adjust a node numerically so the trajectory reaches a body with the wanted periapsis (and optionally apoapsis, period or inclination there). Starts from an existing node (default: the last) or from a zero burn at start_ut. Good for mid-course corrections.',
    assist: 'standard',
    roles: N,
    input: z.object({
      vessel: vessel.optional(),
      body: z.string(),
      periapsis: num.optional(),
      apoapsis: num.optional(),
      inclination: num.optional(),
      period: num.optional(),
      node: num.optional().describe('Id of the node to adjust'),
      start_ut: num.optional().describe('Begin from a zero burn at this time'),
      fix_time: z.boolean().optional().describe('Keep the burn time fixed'),
    }),
    run: (s, a) => {
      const v = pick(s, a.vessel),
        u = s.sim.u;
      closed(v);
      const b = bodyBy(s, a.body) ?? fail(`No body '${a.body}'.`);
      if (a.periapsis === undefined && a.apoapsis === undefined && a.inclination === undefined && a.period === undefined)
        fail('Give at least one of periapsis, apoapsis, inclination, period.');
      let start: Omit<Node, 'id'>,
        before = v.nodes;
      if (a.start_ut !== undefined) {
        soon(s, a.start_ut, 'start_ut');
        if (a.start_ut < u.ut + 10) fail('start_ut must be in the future.');
        start = { ut: a.start_ut, prograde: 0, normal: 0, radial: 0 };
        before = v.nodes.filter((n) => n.ut < a.start_ut);
      } else {
        const n =
          (a.node === undefined ? v.nodes[v.nodes.length - 1] : v.nodes.find((x) => x.id === a.node)) ??
          fail(
            'No node to optimise: call add_node or plan_transfer first, or give start_ut to begin from a zero burn. (node is a node id.)',
          );
        start = { ut: n.ut, prograde: n.prograde, normal: n.normal, radial: n.radial };
        before = v.nodes.filter((x) => x.ut < n.ut);
      }
      const zero = nodeDv(start) === 0,
        r = optimise(
          u,
          conicOf(u, v),
          before,
          start,
          { body: b.id, periapsis: a.periapsis, apoapsis: a.apoapsis, inclination: a.inclination, period: a.period },
          { fixTime: a.fix_time ?? zero, iters: 110, dvScale: zero ? 5 : undefined },
        );
      const later = v.nodes.filter((x) => !before.includes(x) && x.ut > start.ut && Math.abs(x.ut - start.ut) > 1e-6);
      v.nodes = [...before, ...later];
      const placed = placeNode(v, r.node);
      const need = nodeDv(r.node),
        av = burnTime(v, need);
      return {
        node: placed,
        dv: need,
        ...(later.length ? { later_nodes_kept: later.length } : {}),
        dv_available: av.available,
        reached: !!r.patch,
        ...(r.patch && a.inclination !== undefined && Math.abs(r.patch.o.inc / DEG - a.inclination) > 0.5
          ? { note: `The requested inclination of ${a.inclination} deg was not reached from here.` }
          : {}),
        ...(r.patch
          ? { periapsis_km: km(r.patch.o.pe - b.radius), inclination: r.patch.o.inc / DEG, arrival_ut: r.patch.conic.t }
          : {
              misses_by_km: Number.isFinite(r.miss) ? km(r.miss) : null,
              note: 'Goal body not reached. Try another start time or a better initial node.',
            }),
        trajectory: path(s, v),
      };
    },
  },
};
