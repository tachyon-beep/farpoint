import { activeFlare, DAY, warnedFlares, wind } from '../core/environment.ts';
import { situation } from '../core/operations.ts';
import { RESOURCES } from '../core/parts.ts';
import { conicOf, nodeDv } from '../core/planner.ts';
import { predict } from '../core/predict.ts';
import { label } from '../core/hazards.ts';
import { shown } from '../core/instruments.ts';
import { VARS } from '../core/telemetry.ts';
import type { Vessel } from '../core/types.ts';
import { analyse, capacity, crewOf, def, massProps, natural, total } from '../core/vessel.ts';
import { funds, progress } from '../missions/campaign.ts';
import { missionOf } from '../missions/registry.ts';
import { normalised, realismName, report } from '../missions/score.ts';
import type { StateView, SystemView, TruthView, VesselView } from './contract.ts';
import type { Division } from './division.ts';
import type { Session } from './session.ts';

export function systemView(s: Session): SystemView {
  const { sys, ut } = s.sim.u;
  return {
    session: s.serial,
    ut,
    star: sys.star,
    home: sys.home,
    order: sys.order,
    bodies: Object.fromEntries(Object.entries(sys.bodies).map(([k, b]) => [k, { ...b, soi: Number.isFinite(b.soi) ? b.soi : null }])),
  };
}
const TELEMETRY = Object.keys(VARS).filter((k) => !k.startsWith('target_') && k !== 'node_eta' && k !== 'ut');
function vesselView(s: Session, real: Vessel): VesselView {
  const u = s.sim.u,
    v = shown(real),
    craft = v.kind === 'craft';
  return {
    id: v.id,
    name: v.name,
    kind: v.kind,
    body: v.body,
    r: v.r,
    v: v.v,
    q: v.q,
    com: massProps(v).com,
    ground: !!v.ground,
    situation: situation(u, v),
    throttle: v.throttle,
    attitude: v.att?.mode ?? 'free',
    autopilot: v.ap
      ? `${v.ap.kind}: ${v.ap.phase}`
      : v.prog && !v.prog.done
        ? `program: ${v.prog.src.phases[v.prog.phase]?.name ?? v.prog.phase}`
        : null,
    rcs: v.rcs,
    rev: v.rev,
    stages: v.stages,
    crew: crewOf(v),
    crewState: crewOf(v).map((n) => ({
      name: n,
      role: u.crew[n].role,
      dose: u.crew[n].dose ?? 0,
      hungryDays: (u.crew[n].hungry ?? 0) / DAY,
    })),
    link: { ok: v.link.ok, via: v.link.via },
    target: v.target?.id ?? null,
    parts: v.parts.map((p) => {
      const d = def(p);
      return {
        id: p.id,
        def: p.def,
        cat: d.cat,
        pos: p.pos,
        dir: p.dir,
        az: p.az,
        d: d.d,
        h: d.h,
        blunt: d.blunt ?? 1,
        radial: !!d.radial,
        on: p.on,
        dep: p.dep,
        heat: p.temp / d.maxTemp,
        fault: label(p) ?? null,
      };
    }),
    nodes: v.nodes.map((n) => ({ ...n, dv: nodeDv(n) })),
    patches:
      v.ground || !craft
        ? []
        : predict(u.sys, conicOf(u, v), v.nodes, { patches: 5 }).map((p) => ({
            body: p.conic.body,
            t: p.conic.t,
            end: Number.isFinite(p.end) ? p.end : null,
            reason: p.reason,
            r: p.conic.r,
            v: p.conic.v,
          })),
    resources: Object.fromEntries(
      RESOURCES.filter((r) => capacity(v, r) > 0 && !natural(v)).map((r) => [r, { amount: total(v, r), capacity: capacity(v, r) }]),
    ),
    telemetry: craft
      ? {
          ...Object.fromEntries(
            TELEMETRY.map((k) => {
              const x = VARS[k][1](u, v);
              return [k, Number.isFinite(x) && Math.abs(x) < 1e29 ? x : null];
            }),
          ),
          dv: analyse(v, true).reduce((n, x) => n + x.dvVac, 0),
        }
      : {},
  };
}
function truthView(v: Vessel): TruthView {
  const gauges = shown(v).parts;
  return {
    vessel: v.id,
    faults: v.parts.flatMap((p) => [
      ...(p.ail ? [{ part: p.id, cause: p.ail.cause, since: p.ail.since, told: !!p.ail.told, found: !!p.ail.found }] : []),
      // A leak stays unannounced until it is large.
      ...(p.fault ? [{ part: p.id, cause: p.fault, since: null, told: !!label(p), found: !!label(p) }] : []),
    ]),
    resources: Object.fromEntries(RESOURCES.filter((r) => capacity(v, r) > 0 && !natural(v)).map((r) => [r, total(v, r)])),
    tanks: v.parts.flatMap((p, i) =>
      p.cap.methalox ? [{ part: p.id, gauge: gauges[i].res.methalox ?? 0, actual: p.res.methalox ?? 0 }] : [],
    ),
    q: v.q,
  };
}
function teamView(s: Session, d: Division): StateView['team'] {
  // An observer is never a member, so these name everybody who has not agreed, and those still waited for.
  const open = d.waitingFor('observer', Infinity),
    awaited = d.waitingFor('observer');
  return {
    switching: d.switching,
    members: d.roles.map((role) => ({
      role,
      holds: d.duties(role),
      state: !open.includes(role) ? 'ready' : awaited.includes(role) ? 'waiting' : 'silent',
      calls: [...s.clients.values()].reduce((n, c) => n + (c.role === role ? c.calls : 0), 0),
    })),
  };
}
/** Everything the viewer shows, as the instruments give it. Hidden faults and the team's state are added only for a referee. */
export function stateView(s: Session, opts: { referee?: boolean } = {}): StateView {
  const u = s.sim.u,
    d = missionOf(u),
    r = report(s.sim),
    x = r.scenario;
  return {
    session: s.serial,
    ut: u.ut,
    vessels: u.vessels.map((v) => vesselView(s, v)),
    events: u.events.slice(-60),
    mission: d
      ? {
          id: d.id,
          title: d.title,
          assist: u.mission.assist,
          finished: u.mission.finished,
          score: r.score,
          maxScore: 100,
          objectives: r.objectives.map((o) => ({ id: o.id, text: o.text, points: o.points, done: o.done })),
          scenario: x
            ? {
                level: x.level,
                world: x.world,
                seed: r.seed,
                label: x.label,
                unit: x.unit,
                value: x.value,
                witness: x.witness,
                bound: x.bound,
                scale: x.scale,
                points: normalised(x.value, x.witness, x.bound, x.scale === 'by ratio'),
                directives: (u.mission.issued ?? []).map(({ ut, text }) => ({ ut, text })),
              }
            : null,
        }
      : null,
    realism: realismName(u.realism),
    environment: {
      flare: ((f) => f && { level: f.level, until: f.end })(activeFlare(u)),
      expected: warnedFlares(u),
      wind: u.realism.winds
        ? [0, 5000, 11000, 20000, 35000].map((altitude) => {
            const w = wind(u.sys.seed, u.sys.bodies[u.sys.home], altitude, u.ut);
            return { altitude, speed: Math.hypot(w.east, w.north), from: (Math.atan2(-w.east, -w.north) * 57.29578 + 360) % 360 };
          })
        : [],
    },
    campaign: u.campaign
      ? {
          funds: funds(u),
          reputation: u.campaign.rep,
          science: u.science.total - u.campaign.sciSpent,
          tech: u.campaign.tech,
          contracts: u.campaign.contracts.map((c) => ({
            id: c.id,
            title: c.title,
            brief: c.brief,
            state: c.state,
            reward: c.reward,
            deadline: c.deadline ?? null,
            note: c.state === 'active' ? progress(s.sim, c).note : '',
          })),
        }
      : null,
    messages: s.messages.slice(-60).map(({ ut, from, role, text }) => ({ ut, from, role, text })),
    frameEnd: s.sim.frameBase + s.sim.frames.length,
    ...(opts.referee
      ? {
          referee: u.vessels.map(truthView),
          ...(s.division ? { team: teamView(s, s.division) } : {}),
        }
      : {}),
  };
}
