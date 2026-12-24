import { z } from 'zod';
import { DEG, len, scale } from '../../core/vec.ts';
import {
  air,
  bodyAbs,
  bodyState,
  latLon,
  flattest,
  richest,
  richness,
  slope,
  surfaceHeight,
  latLonDir,
  terrain,
} from '../../core/bodies.ts';
import { compile } from '../../core/expr.ts';
import { activeFlare, DAY, dustFactor, inShadow, warnedFlares, wind } from '../../core/environment.ts';
import { label, loadLimit } from '../../core/hazards.ts';
import { CHANNELS, channelsOf, readAll, shown } from '../../core/instruments.ts';
import { renderMap, renderVessel } from '../render.ts';
import { stateView, systemView } from '../views.ts';
import { analyse, def, topo } from '../../core/vessel.ts';
import { bodyOf, orbitOf, VARS } from '../../core/telemetry.ts';
import { evalOn } from '../../core/guidance.ts';
import { assess, conicOf } from '../../core/planner.ts';
import { forecast } from '../../core/operations.ts';
import { num, seen, path, bodyBy, status, km, brief, vessel, known, fail, pick, afterNodes, type Tool, careOf } from './shared.ts';

export const telemetryTools: Record<string, Tool> = {
  get_status: {
    desc: 'Full flight state of a vessel: position, orbit, attitude, delta-v, resources, power, link, target. Without vessel, a summary of all vessels.',
    reads: true,
    input: z.object({ vessel: vessel.optional() }),
    run: (s, a) =>
      a.vessel === undefined && s.sim.u.vessels.filter((v) => v.kind === 'craft').length !== 1
        ? {
            ut: s.sim.u.ut,
            vessels: s.sim.u.vessels.filter((v) => v.kind === 'craft').map((v) => brief(s, v)),
            debris: s.sim.u.vessels.filter((v) => v.kind === 'debris').length,
          }
        : status(s, pick(s, a.vessel)),
  },
  get_parts: {
    desc: 'Parts of a vessel with state (fuel, temperature, deployed, running), remaining stages with delta-v, and docking ports.',
    reads: true,
    input: z.object({ vessel: vessel.optional() }),
    run: (s, a) => {
      const real = pick(s, a.vessel),
        v = shown(real),
        t = topo(v);
      return {
        parts: v.parts.map((p) => {
          const d = def(p),
            r = Object.entries(p.res)
              .filter(([, x]) => x! > 0 && p.def !== 'rock')
              .map(([k, x]) => `${k} ${x!.toFixed(1)}`)
              .join(', ');
          return `${p.id}: ${p.def}${r ? ' [' + r + ']' : ''}${d.engine || d.gen?.fuel || d.drill || d.refine ? (p.on ? ' ON' : ' off') : ''}${d.chute ? ' ' + (p.dep ? ['', 'semi-open', 'open', 'cut'][p.dep] : p.used ? 'armed' : 'packed') : d.deploys ? (p.dep ? ' deployed' : ' stowed') : ''}${p.crew.length ? ' crew: ' + p.crew.join(', ') : ''}${known(p) && seen(s, real) ? ` FAULT: ${label(p)}` : ''}${v.strict && d.engine?.ignitions && d.engine.ignitions < 99 ? ` ignitions ${p.starts ?? 0}/${d.engine.ignitions}` : ''}${p.data.length ? ` data: ${p.data.length}` : ''}${p.temp > 500 ? ` ${p.temp.toFixed(0)} K` : ''}${d.port ? (p.dock ? ` docked to ${v.members?.[v.parts.find((q) => q.id === p.dock!.other)?.own ?? '']?.name ?? 'another vessel'}` : t.kids.get(p.id)!.length && p.at !== 'root' ? '' : ' free port') : ''}`;
        }),
        stages: v.stages,
        stage_dv: analyse(v, true).map((x) => ({ parts: x.parts, dv_vac: x.dvVac, burn_time: x.burnTime, twr_vac: x.twrVac })),
      };
    },
  },
  get_telemetry: {
    desc: `Instrument channels of a vessel: readings now and a table of recent ones. Channels: ${Object.entries(CHANNELS)
      .map(([k, c]) => k + (c.of ? ':<part>' : ''))
      .join(', ')}. Name channels to choose them; a name without a part stands for all its parts.`,
    reads: true,
    input: z.object({
      vessel: vessel.optional(),
      channels: z.array(z.string()).max(40).optional().describe('Default: all now, and none in the table'),
      rows: num.int().min(1).max(60).optional().describe('Rows of recent history, newest last (default 20)'),
      since_ut: num.optional().describe('Oldest record wanted'),
    }),
    run: (s, a) => {
      const v = pick(s, a.vessel),
        u = s.sim.u,
        all = channelsOf(v);
      if (!seen(s, v)) fail(`No telemetry from ${v.name}: it is out of contact.`);
      const names: string[] = (a.channels ?? all).flatMap((c: string) => {
          const l = all.filter((k) => k === c || k.startsWith(c + ':'));
          return l.length ? l : fail(`No channel '${c}' on ${v.name}. Channels: ${all.join(', ')}.`);
        }),
        now = readAll(u, v),
        rows = (s.sim.history.get(v.id) ?? []).filter((r) => r.ut >= (a.since_ut ?? 0) && r.ut < u.ut),
        want = a.rows ?? 20,
        gap = Math.max(1, Math.ceil(rows.length / want));
      return {
        ut: u.ut,
        readings: Object.fromEntries(names.map((k) => [k, now[k]])),
        ...(a.channels || a.rows
          ? {
              history: [
                ['ut', ...names].join(','),
                ...rows
                  .filter((_, i) => (rows.length - 1 - i) % gap === 0)
                  .map((r) => [r.ut.toFixed(1), ...names.map((k) => (Number.isFinite(r[k]) ? +r[k].toPrecision(5) : ''))].join(',')),
              ],
            }
          : {}),
        units: Object.fromEntries([...new Set(names.map((k) => k.split(':')[0]))].map((k) => [k, CHANNELS[k].text])),
      };
    },
  },
  get_trajectory: {
    desc: 'Predicted path as successive orbits through each sphere of influence, including planned nodes, encounters, entry and impact. With target_body, also the closest approach to it.',
    reads: true,
    input: z.object({
      vessel: vessel.optional(),
      target_body: z.string().optional(),
      revolutions: num.int().min(1).max(50).optional().describe('How many revolutions to search for encounters (default 3)'),
    }),
    run: (s, a) => {
      const v = pick(s, a.vessel),
        u = s.sim.u;
      if (v.ground) return { note: `${v.name} is on the surface of ${v.body}.` };
      const out: Record<string, unknown> = { ut: u.ut, trajectory: path(s, v, v.nodes, a.revolutions ?? 3), nodes: v.nodes };
      if (a.target_body) {
        const b = bodyBy(s, a.target_body) ?? fail(`No body '${a.target_body}'.`);
        if (b.id === v.body) return { ...out, note: `${v.name} is already near ${b.name}; the trajectory above starts there.` };
        if (!b.parent) fail('The star has no approach distance.');
        const last = v.nodes.length ? v.nodes[v.nodes.length - 1].ut : u.ut,
          r = assess(u, conicOf(u, v), v.nodes, { ut: last + 5.001, prograde: 0, normal: 0, radial: 0 }, { body: b.id });
        out.approach = r.patch
          ? { enters: b.id, periapsis_km: km(r.patch.o.pe - b.radius), ut: r.patch.conic.t }
          : { misses_by_km: Number.isFinite(r.miss) ? km(r.miss) : null, soi_radius_km: km(b.soi) };
      }
      return out;
    },
  },
  get_body: {
    desc: 'Data for a star, planet or moon: gravity, atmosphere, orbit, sphere of influence, current position. Without body, lists the system. With latitude and longitude, also reports terrain height and slope there and the five gentlest landing sites within range degrees (default 3, up to 90).',
    reads: true,
    input: z.object({
      body: z.string().optional(),
      latitude: num.min(-90).max(90).optional(),
      longitude: num.optional(),
      range: num.min(0.05).max(90).optional().describe('Search radius for flat ground and ore, degrees'),
    }),
    run: (s, a) => {
      const { sys, ut } = s.sim.u;
      if (!a.body)
        return {
          bodies: sys.order.map((id) => {
            const b = sys.bodies[id];
            return {
              id,
              kind: b.kind,
              orbits: b.parent,
              radius_km: km(b.radius),
              sma_km: b.orbit ? km(b.orbit.sma) : undefined,
              note: b.note,
            };
          }),
        };
      const b = bodyBy(s, a.body) ?? fail(`No body '${a.body}'. Bodies: ${sys.order.join(', ')}.`),
        o = b.orbit,
        g = b.mu / b.radius ** 2,
        d = a.latitude !== undefined && a.longitude !== undefined ? latLonDir(a.latitude, a.longitude) : null,
        p = bodyState(sys, b.id, ut).r;
      return {
        id: b.id,
        name: b.name,
        kind: b.kind,
        orbits: b.parent,
        moons: sys.children[b.id],
        note: b.note,
        mu: b.mu,
        radius: b.radius,
        surface_gravity: g,
        rotation_period: b.rotPeriod,
        soi_radius: Number.isFinite(b.soi) ? b.soi : null,
        highest_terrain: b.relief,
        has_ocean: b.ocean,
        landable: b.surface,
        science_multiplier: b.sci,
        atmosphere: b.atm
          ? {
              top: b.atm.height,
              surface_pressure: b.atm.p0,
              surface_pressure_atm: b.atm.p0 / 101325,
              scale_height: b.atm.scale,
              surface_density: air(b, 0).rho,
            }
          : null,
        ...(o && Math.abs(b.rotPeriod - 2 * Math.PI * Math.sqrt(o.sma ** 3 / sys.bodies[b.parent!].mu)) < 1
          ? { tidally_locked: true, longitude_facing_parent: latLon(b, scale(p, -1), ut).lon }
          : {}),
        ...(b.id === sys.star ? {} : { longitude_of_noon_now: latLon(b, scale(bodyAbs(sys, b.id, ut).r, -1), ut).lon }),
        low_orbit_speed: Math.sqrt(b.mu / (b.radius + (b.atm?.height ?? b.relief) + 10000)),
        escape_speed_surface: Math.sqrt((2 * b.mu) / b.radius),
        stationary_orbit_radius: Math.cbrt((b.mu * b.rotPeriod ** 2) / (4 * Math.PI ** 2)),
        orbit: o && {
          sma: o.sma,
          eccentricity: o.ecc,
          inclination: o.inc / DEG,
          lan: o.lan / DEG,
          arg_periapsis: o.argp / DEG,
          period: 2 * Math.PI * Math.sqrt(o.sma ** 3 / sys.bodies[b.parent!].mu),
          angle_now: (Math.atan2(p[1], p[0]) / DEG + 360) % 360,
          distance_now: len(p),
        },
        ...(d
          ? {
              terrain: {
                height: terrain(b, d),
                surface: surfaceHeight(b, d),
                water: b.ocean && terrain(b, d) < 0,
                slope: slope(b, d),
                ore_richness: `survey:${b.id}` in s.sim.u.flags ? richness(b, d) : 'unknown: survey this body from orbit first',
                ...(`survey:${b.id}` in s.sim.u.flags ? { richest_nearby: richest(b, a.latitude, a.longitude, a.range ?? 3) } : {}),
                gentlest_sites: flattest(b, a.latitude, a.longitude, a.range ?? 3, 5),
              },
            }
          : {}),
      };
    },
  },
  get_events: {
    desc: 'Flight event log, newest last.',
    reads: true,
    input: z.object({ since_ut: num.optional(), vessel: z.string().optional(), limit: num.int().min(1).max(200).optional() }),
    run: (s, a) => ({
      events: s.sim.u.events
        .filter((e) => e.ut >= (a.since_ut ?? 0) && (!a.vessel || e.vessel === (s.sim.find(a.vessel)?.id ?? a.vessel)))
        .slice(-(a.limit ?? 40))
        .map((e) => `[${e.ut.toFixed(1)}] ${e.vessel ?? '-'} ${e.type}: ${e.msg}`),
    }),
  },
  get_environment: {
    desc: 'Weather and space weather: wind by altitude now and in the coming hours, dust on Rusk, solar flares in progress and expected within a day, and for a vessel its radiation and supplies.',
    reads: true,
    input: z.object({ vessel: vessel.optional(), body: z.string().optional() }),
    run: (s, a) => {
      const u = s.sim.u,
        v = a.vessel ? pick(s, a.vessel) : undefined,
        b = a.body ? (bodyBy(s, a.body) ?? fail(`No body '${a.body}'.`)) : v ? bodyOf(u, v) : u.sys.bodies[u.sys.home],
        f = activeFlare(u),
        top = b.atm?.height ?? 0;
      const at = (t: number): Record<string, unknown> => ({
        in_hours: (t - u.ut) / 3600,
        wind: [0, 0.03, 0.07, 0.12, 0.16, 0.2, 0.28, 0.4].map((h) => {
          const w = wind(u.sys.seed, b, h * top, t);
          return `${((h * top) / 1000).toFixed(0)} km: ${Math.hypot(w.east, w.north).toFixed(0)} m/s from ${((Math.atan2(-w.east, -w.north) / DEG + 360) % 360).toFixed(0)}`;
        }),
      });
      return {
        realism: s.realism,
        ut: u.ut,
        body: b.id,
        winds: !u.realism.winds ? 'calm (not simulated here)' : !b.atm ? 'no atmosphere' : [0, 1, 2, 4, 8].map((h) => at(u.ut + h * 3600)),
        ...(b.id === 'rusk' && u.realism.winds ? { sunlight_through_dust: dustFactor(u, 'rusk') } : {}),
        solar_flare: !u.realism.storms ? 'not simulated here' : f ? { strength: f.level, ends_ut: f.end } : 'quiet',
        flares_expected: warnedFlares(u).map((x) => ({
          strength: x.level,
          starts_ut: x.start,
          ends_ut: x.end,
          dose_if_unprotected: (x.level * 4 * (x.end - x.start)) / DAY,
        })),
        ...(v
          ? {
              vessel: {
                id: v.id,
                in_shadow: inShadow(u, v),
                load_limit_kPa_deg: Number.isFinite(loadLimit(v)) ? loadLimit(v) / 1000 : 'not slender',
                ...careOf(s, v),
              },
            }
          : {}),
      };
    },
  },
  predict_link: {
    desc: "Radio contact periods for a vessel over the coming time (default one day), assuming no manoeuvres, with the relay used and the share in sunlight. With latitude and longitude (and body), answers for that landing site with this vessel's antennas instead.",
    reads: true,
    assist: 'standard',
    input: z.object({
      vessel: vessel.optional(),
      duration: num.positive().max(1e8).optional(),
      body: z.string().optional(),
      latitude: num.min(-90).max(90).optional(),
      longitude: num.optional(),
    }),
    run: (s, a) => {
      const v = pick(s, a.vessel),
        u = s.sim.u,
        b = a.body ? (bodyBy(s, a.body) ?? fail(`No body '${a.body}'.`)) : bodyOf(u, v);
      if ((a.latitude === undefined) !== (a.longitude === undefined)) fail('Give both latitude and longitude.');
      const f = forecast(
        s.sim,
        v,
        a.duration ?? 21549,
        a.latitude === undefined ? undefined : { body: b.id, lat: a.latitude, lon: a.longitude },
      );
      return {
        now: u.ut,
        valid_until: f.until,
        contact_fraction: f.contact,
        windows: f.windows.slice(0, 20),
        ...(f.windows.length > 20 ? { more: f.windows.length - 20 } : {}),
      };
    },
  },
  predict_landing: {
    desc: 'Rehearse the descent with full physics and no further commands: the vessel holds surface_retrograde with parachutes armed, as after an entry burn. Returns landing point, peak load and heating. drop_stages (default true) first separates everything below decouplers. With after_nodes, planned burns are applied first. With with_program, the uploaded program flies the descent instead. Does not change the simulation.',
    reads: true,
    assist: 'standard',
    input: z.object({
      vessel: vessel.optional(),
      drop_stages: z.boolean().optional(),
      after_nodes: z.boolean().optional(),
      with_program: z.boolean().optional(),
    }),
    run: (s, a) => {
      const v = pick(s, a.vessel);
      if (a.with_program && (!v.prog || v.prog.done)) fail('No program is running; upload_program first.');
      if (v.ground) fail(`${v.name} is already on the surface.`);
      let x = v;
      const wait = a.after_nodes && v.nodes.length ? afterNodes(s, v) : null;
      if (wait) {
        if (wait.body !== v.body) fail('The last node lies in another sphere of influence.');
        x = { ...v, r: wait.r, v: wait.v };
      }
      const r = s.sim.rehearse(x, a.drop_stages !== false, 3e6, wait?.t, a.with_program === true);
      return {
        result: r.ended,
        ut: r.ut,
        ...(r.lat === undefined ? {} : { latitude: r.lat, longitude: r.lon, biome: r.biome }),
        detail: r.touchdown,
        ...(r.crew ? { crew: r.crew } : {}),
        max_g: r.maxG,
        max_q: r.maxQ,
        hottest_fraction_of_limit: r.hottest,
        ablator_left: r.ablator,
      };
    },
  },
  evaluate: {
    desc: "Evaluate an expression, optionally on a vessel's telemetry, e.g. 'sqrt(3.5316e12/700000)' or 'stop_agl'.",
    reads: true,
    input: z.object({ expression: z.string(), vessel: vessel.optional() }),
    run: (s, a) => {
      const c = compile(a.expression),
        v = c.names.length ? pick(s, a.vessel) : undefined;
      for (const n of c.names)
        if (!(n in VARS) && !(v?.prog && n in v.prog.vars)) fail(`Unknown variable '${n}'. Variables: ${Object.keys(VARS).join(', ')}.`);
      return { value: v ? evalOn(s.sim.u, v, a.expression) : c.run(() => 0) };
    },
  },
  view_image: {
    desc: 'Return a picture (PNG) for models that can see: view map (orbits around a body or vessel) or vessel (side view of the part stack), with a short text summary.',
    reads: true,
    input: z.object({
      view: z.enum(['map', 'vessel']),
      focus: z.string().optional().describe('Body or vessel for the map'),
      span_km: num.positive().optional().describe('Half-width of the map'),
      vessel: vessel.optional(),
    }),
    run: (s, a) => {
      const st = stateView(s);
      if (a.view === 'vessel') {
        const v = pick(s, a.vessel ?? a.focus);
        return {
          png: renderVessel(st.vessels.find((x) => x.id === v.id)!),
          picture: `side view of ${v.name}`,
          height: topo(v).topZ - topo(v).bottomZ,
          parts_top_to_bottom: [...v.parts]
            .filter((p) => !def(p).radial)
            .sort((x, y) => y.pos[2] - x.pos[2])
            .map((p) => p.id),
        };
      }
      const v =
          a.focus && !bodyBy(s, a.focus)
            ? pick(s, a.focus)
            : a.focus
              ? null
              : a.vessel
                ? pick(s, a.vessel)
                : s.sim.u.vessels.find((x) => x.kind === 'craft'),
        focus = v ? v.id : a.focus ? bodyBy(s, a.focus)!.id : s.sim.u.sys.home;
      return {
        png: renderMap(st, systemView(s), { focus, span: a.span_km ? a.span_km * 1000 : undefined }),
        picture: `map centred on ${v ? v.name : focus}, seen from the north`,
        vessels: s.sim.u.vessels
          .filter((x) => x.kind !== 'debris')
          .map((x) => {
            const o = orbitOf(s.sim.u, x),
              R = bodyOf(s.sim.u, x).radius;
            return x.ground
              ? `${x.name}: on ${x.body}`
              : `${x.name}: ${km(o.pe - R)} x ${Number.isFinite(o.ap) ? km(o.ap - R) : 'escape'} km about ${x.body}`;
          }),
      };
    },
  },
};
