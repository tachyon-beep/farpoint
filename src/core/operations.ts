import { type V3, add, clamp, cross, dot, len, norm, scale, sub, DEG } from './vec.ts';
import { biome, bodyAbs, latLonDir, richness, SOLAR_REF, surfaceHeight, terrain, toFixed, toInertial } from './bodies.ts';
import { kepler, orbitInfo } from './orbit.ts';
import type { Universe, Vessel, VPart, ScienceData } from './types.ts';
import { capacity, crewOf, def, draw, store, total } from './vessel.ts';
import { altitude, bodyOf } from './telemetry.ts';
import type { Sim } from './sim.ts';
import { DAY, blind, activeFlare, dustFactor } from './environment.ts';
import { fit, plasma } from './hazards.ts';
import { gainLoss, has, holds, parasite, silent, worst } from './faults.ts';
import { shown } from './instruments.ts';

// ---- Power -------------------------------------------------------------------

/** Fraction of full sunlight reaching the vessel, averaged over the orbit for long steps. */
export function sunlight(u: Universe, v: Vessel, dt = 0): number {
  const b = bodyOf(u, v);
  if (b.kind === 'star') return (SOLAR_REF / len(v.r)) ** 2;
  const abs = add(bodyAbs(u.sys, v.body, u.ut).r, v.r),
    k = (SOLAR_REF / len(abs)) ** 2,
    s = scale(norm(abs), -1);
  const o = v.ground ? null : orbitInfo(b.mu, v.r, v.v);
  if (dt > (o ? o.period : b.rotPeriod) / 8)
    return k * (v.ground ? 0.5 : 1 - Math.asin(clamp(b.radius / Math.max(b.radius, o!.sma), 0, 1)) / Math.PI);
  const along = dot(v.r, s);
  return along < 0 && len(sub(v.r, scale(s, along))) < b.radius ? 0 : k;
}
export function powerRates(u: Universe, v: Vessel, dt = 0): { gen: number; use: number; sun: number } {
  const sun = v.parts.some((p) => def(p).solar) ? sunlight(u, v, dt) * (v.ground || altitude(u, v) < 30000 ? dustFactor(u, v.body) : 1) : 0;
  let gen = 0,
    use = 0.01 * crewOf(v).length;
  for (const p of v.parts) {
    const d = def(p);
    if (p.ail) use += parasite(p.ail);
    if (p.fault || has(p, 'jammed_panel') || has(p, 'dead_unit')) continue;
    if (d.solar && (!d.deploys || p.dep)) gen += d.solar * sun;
    if (d.recycle && u.realism.lifeSupport && crewOf(v).length) use += 1.2;
    if (d.gen && !d.gen.fuel) gen += d.gen.ec;
    if (d.gen?.fuel && p.on) gen += d.gen.ec;
    if (d.draw) use += d.draw;
  }
  return { gen, use, sun };
}

export function power(sim: Sim, v: Vessel, dt: number): void {
  const u = sim.u;
  // A fuel cell that runs short this step gives only the charge its fuel paid for.
  let partial = 0;
  for (const p of v.parts) {
    const g = def(p).gen;
    if (!g?.fuel || !p.on || dt <= 0) continue;
    const f = draw(v, 'methalox', g.fuel * dt) / (g.fuel * dt);
    if (f < 0.999) {
      p.on = false;
      partial += g.ec * f;
    }
  }
  const rates = powerRates(u, v, dt),
    use = rates.use,
    gen = rates.gen + partial;
  const net = (gen - use) * dt;
  if (net > 0) store(v, 'ec', net);
  else draw(v, 'ec', -net);
  const weak = worst(v, 'weak_battery');
  if (weak !== null) draw(v, 'ec', (total(v, 'ec') - holds(weak) * capacity(v, 'ec')) * (1 - Math.exp(-dt / 1500)));
  const flat = total(v, 'ec') < 0.01,
    dead = !crewOf(v).length && flat;
  // A crewed vessel stays under control, but its wheels stop; stranded people have none to begin with.
  if (crewOf(v).length && flat !== !!v.flat && crewOf(v).some((n) => !u.crew[n].guest)) {
    if (flat) {
      v.flat = true;
      sim.event(v, 'power_out', `${v.name} ran out of electric charge: reaction wheels and instruments that need it have stopped.`, true);
    } else {
      delete v.flat;
      sim.event(v, 'power_restored', `${v.name} has power again.`);
    }
  }
  if (dead !== v.dead) {
    v.dead = dead;
    if (dead) {
      v.throttle = 0;
      v.ap = null;
      v.push = null;
      sim.event(
        v,
        'power_out',
        `${v.name} ran out of electric charge and is uncontrollable until it recharges.`,
        v.parts.some((p) => def(p).probe),
      );
    } else sim.event(v, 'power_restored', `${v.name} has power again.`);
  }
}

// ---- Communications -------------------------------------------------------------

const GROUND = 2.5e11,
  INTERNAL = 5e3;
const antennaPower = (v: Vessel, relay: boolean): number => {
  let best = relay ? 0 : INTERNAL;
  for (const p of v.parts) {
    const a = def(p).antenna;
    if (a && !p.fault && (!def(p).deploys || p.dep) && (!relay || a.relay))
      best = Math.max(best, p.ail ? a.power * gainLoss(p.ail) : a.power);
  }
  return best;
};
/** Range the direct link to the home planet could span over the present distance, dB. */
export function linkMargin(u: Universe, v: Vessel): number {
  const d = len(sub(add(bodyAbs(u.sys, v.body, u.ut).r, v.r), bodyAbs(u.sys, u.sys.home, u.ut).r)),
    R = Math.sqrt(antennaPower(v, false) * GROUND) * (activeFlare(u) ? 0.5 : 1);
  return 20 * Math.log10(R / d);
}
const rateOf = (v: Vessel): number =>
  v.parts.reduce((r, p) => {
    const a = def(p).antenna;
    return a && (!def(p).deploys || p.dep) ? Math.max(r, a.rate) : r;
  }, 0.5);

export function comms(sim: Sim): void {
  const u = sim.u,
    craft = u.vessels.filter((v) => v.kind === 'craft');
  if (!craft.length) return;
  const pos = new Map(u.sys.order.map((id) => [id, bodyAbs(u.sys, id, u.ut).r])),
    home = pos.get(u.sys.home)!;
  const at = craft.map((v) => add(pos.get(v.body)!, v.r));
  const clear = (a: V3, b: V3, skip?: string): boolean => {
    const d = sub(b, a),
      L = len(d),
      n = scale(d, 1 / (L || 1));
    for (const id of u.sys.order) {
      if (id === skip) continue;
      const c = sub(pos.get(id)!, a),
        s = dot(c, n);
      if (s > 0 && s < L && len(sub(c, scale(n, s))) < u.sys.bodies[id].radius * 0.998) return false;
    }
    return true;
  };
  const fade = activeFlare(u) ? 0.5 : 1,
    how = craft.map(() => ''),
    queue: number[] = [];
  craft.forEach((v, i) => {
    const R = Math.sqrt(antennaPower(v, false) * GROUND) * fade;
    if (plasma(u, v) || v.dead || silent(v, u.ut)) return;
    if (len(sub(at[i], home)) < R && clear(at[i], home, u.sys.home)) {
      how[i] = 'direct';
      if (!v.dead && antennaPower(v, true)) queue.push(i);
    }
  });
  while (queue.length) {
    const k = queue.shift()!,
      pw = antennaPower(craft[k], true);
    craft.forEach((v, i) => {
      if (
        how[i] ||
        len(sub(at[i], at[k])) > Math.sqrt(antennaPower(v, false) * pw) * fade ||
        plasma(u, v) ||
        v.dead ||
        silent(v, u.ut) ||
        !clear(at[i], at[k])
      )
        return;
      how[i] = `relay ${craft[k].name}`;
      if (!v.dead && antennaPower(v, true)) queue.push(i);
    });
  }
  craft.forEach((v, i) => {
    const ok = how[i] !== '';
    if (v.link.ok !== ok && !crewOf(v).length)
      sim.event(
        v,
        ok ? 'signal_acquired' : 'signal_lost',
        ok
          ? `${v.name} regained contact (${how[i]}).`
          : `${v.name} lost contact with mission control. Uploaded programs continue; new commands are refused until contact returns.`,
      );
    v.link = { ok, via: how[i] || 'none', rate: rateOf(v) };
  });
}

export interface LinkWindow {
  from: number;
  to: number;
  via: string;
  sunlit: number;
}
/**
 * Contact periods for a vessel, or for a surface site as if the vessel stood there, assuming nobody manoeuvres.
 * Ends early when a vessel involved would leave its current sphere of influence or meet the ground.
 */
export function forecast(
  sim: Sim,
  v: Vessel,
  span: number,
  site?: { body: string; lat: number; lon: number },
): { windows: LinkWindow[]; until: number; contact: number } {
  const u = structuredClone(sim.u),
    me = u.vessels.find((x) => x.id === v.id)!,
    t0 = u.ut,
    all = u.vessels.filter((x) => x.kind === 'craft'),
    quiet = { u, event: () => undefined } as unknown as Sim;
  if (site) {
    const b = u.sys.bodies[site.body],
      dir = latLonDir(site.lat, site.lon);
    me.body = site.body;
    me.ground = { dir, rad: b.radius + surfaceHeight(b, dir) + 2, q: [0, 0, 0, 1], splash: false, tipped: false };
  }
  blind(u);
  const start = new Map(all.map((x) => [x.id, { r: x.r, v: x.v }]));
  let end = t0 + span;
  for (const x of all) if (!x.ground) end = Math.min(end, sim.horizon(x));
  const n = 600,
    out: LinkWindow[] = [];
  let cur: LinkWindow | null = null,
    contact = 0,
    lit = 0,
    k = 0;
  for (let i = 0; i <= n; i++) {
    u.ut = t0 + ((end - t0) * i) / n;
    for (const x of all) {
      const b = u.sys.bodies[x.body];
      if (x.ground) x.r = toInertial(b, scale(x.ground.dir, x.ground.rad), u.ut);
      else x.r = kepler(b.mu, start.get(x.id)!.r, start.get(x.id)!.v, u.ut - t0).r;
    }
    comms(quiet);
    if (me.link.ok) {
      contact++;
      if (!cur || cur.via !== me.link.via) {
        if (cur) {
          cur.sunlit = lit / k;
          out.push(cur);
        }
        cur = { from: u.ut, to: u.ut, via: me.link.via, sunlit: 0 };
        lit = 0;
        k = 0;
      }
      cur.to = u.ut;
      k++;
      if (sunlight(u, me) > 0) lit++;
    } else if (cur) {
      cur.sunlit = lit / k;
      out.push(cur);
      cur = null;
    }
  }
  if (cur) {
    cur.sunlit = lit / k;
    out.push(cur);
  }
  return { windows: out, until: end, contact: contact / (n + 1) };
}

// ---- Science ---------------------------------------------------------------------

export const EXPERIMENTS: Record<
  string,
  { name: string; base: number; tx: number; ec: number; single?: boolean; where: string[]; biome: string[]; air?: boolean }
> = {
  temperature: {
    name: 'Temperature scan',
    base: 4,
    tx: 0.9,
    ec: 8,
    where: ['landed', 'splashed', 'flying_low', 'flying_high', 'space_low', 'space_high'],
    biome: ['landed', 'splashed', 'flying_low'],
  },
  pressure: {
    name: 'Pressure scan',
    base: 6,
    tx: 0.9,
    ec: 12,
    where: ['landed', 'splashed', 'flying_low', 'flying_high'],
    biome: ['landed', 'splashed'],
    air: true,
  },
  culture: {
    name: 'Culture exposure',
    base: 10,
    tx: 0.35,
    ec: 15,
    single: true,
    where: ['landed', 'splashed', 'flying_low', 'flying_high', 'space_low', 'space_high'],
    biome: ['landed', 'splashed'],
  },
  materials: {
    name: 'Materials exposure',
    base: 18,
    tx: 0.35,
    ec: 30,
    single: true,
    where: ['landed', 'splashed', 'flying_low', 'flying_high', 'space_low', 'space_high'],
    biome: ['landed', 'splashed'],
  },
  survey: { name: 'Ore survey', base: 12, tx: 1, ec: 40, where: ['space_low'], biome: [] },
  seismic: { name: 'Seismic record', base: 15, tx: 0.8, ec: 15, where: ['landed'], biome: ['landed'] },
  gravity: {
    name: 'Gravity map',
    base: 14,
    tx: 0.8,
    ec: 18,
    where: ['landed', 'splashed', 'space_low', 'space_high'],
    biome: ['landed', 'space_low'],
  },
  air: {
    name: 'Air composition',
    base: 14,
    tx: 0.8,
    ec: 20,
    where: ['landed', 'splashed', 'flying_low', 'flying_high'],
    biome: ['landed'],
    air: true,
  },
  crew_report: {
    name: 'Crew report',
    base: 4,
    tx: 1,
    ec: 5,
    where: ['landed', 'splashed', 'flying_low', 'flying_high', 'space_low', 'space_high'],
    biome: ['landed', 'splashed', 'flying_low'],
  },
  eva_report: {
    name: 'EVA report',
    base: 6,
    tx: 1,
    ec: 5,
    where: ['landed', 'splashed', 'space_low', 'space_high'],
    biome: ['landed', 'splashed', 'space_low'],
  },
  sample: { name: 'Surface sample', base: 24, tx: 0.25, ec: 20, where: ['landed', 'splashed'], biome: ['landed', 'splashed'] },
};
const SITUATION: Record<string, number> = { landed: 1.2, splashed: 1, flying_low: 0.7, flying_high: 0.9, space_low: 1, space_high: 1.3 };
export function situation(u: Universe, v: Vessel): string {
  const b = bodyOf(u, v),
    alt = altitude(u, v);
  if (v.ground) return v.ground.splash ? 'splashed' : 'landed';
  if (b.atm && alt < b.atm.height) return alt < b.atm.height * 0.26 ? 'flying_low' : 'flying_high';
  return alt < b.radius * 0.45 ? 'space_low' : 'space_high';
}
export function sample(sim: Sim, v: Vessel, exp: string, holder: VPart): string {
  const u = sim.u,
    e = EXPERIMENTS[exp],
    b = bodyOf(u, v),
    sit = situation(u, v);
  if (!e.where.includes(sit)) return `${e.name}: does not work in situation '${sit}' (works in ${e.where.join(', ')}).`;
  if (holder.fault) return `${e.name}: ${holder.id} has failed.`;
  if (has(holder, 'dead_unit')) return `${e.name}: ${holder.id} gave no reading.`;
  if (exp === 'survey' && (!b.surface || !(orbitInfo(b.mu, v.r, v.v).inc > 1.04 && orbitInfo(b.mu, v.r, v.v).inc < 2.1)))
    return `${e.name}: needs a landable body and an orbit inclined 60 to 120 degrees.`;
  if (e.air && !b.atm) return `${e.name}: ${b.name} has no atmosphere.`;
  const bio = e.biome.includes(sit) ? biome(b, v.r, u.ut) : '',
    subject = `${exp}@${b.id}:${sit}${bio ? ':' + bio : ''}`;
  if (holder.data.some((d) => d.subject === subject)) return `${e.name}: this result is already stored in ${holder.id}.`;
  if (e.single && holder.used) return `${e.name}: ${holder.id} is single use and already spent.`;
  if (def(holder).exp && holder.data.length) return `${e.name}: ${holder.id} still holds data; transmit it first.`;
  const done = u.science.subjects[subject] ?? 0,
    value =
      e.base *
      b.sci *
      SITUATION[sit] *
      (b.id === u.sys.home && sit === 'landed' ? 0.3 : 1) *
      (crewOf(v).some((c) => u.crew[c]?.role === 'scientist' && fit(u, c)) ? 1.25 : 1),
    title = `${e.name}, ${b.name} ${sit.replace('_', ' ')}${bio ? ' (' + bio + ')' : ''}`;
  holder.data.push({ subject, title, value, exp });
  if (e.single) holder.used = true;
  sim.event(
    v,
    'science',
    `Recorded ${title}: worth ${(value * (1 - done)).toFixed(1)} if returned, ${(value * (1 - done) * e.tx).toFixed(1)} if transmitted now.`,
  );
  return `Recorded ${title} in ${holder.id}: ${(value * (1 - done)).toFixed(1)} science if returned, ${(value * (1 - done) * e.tx).toFixed(1)} if transmitted.`;
}
export function runAll(sim: Sim, v: Vessel): string[] {
  return v.parts.filter((p) => def(p).exp).map((p) => sample(sim, v, def(p).exp!, p));
}
function credit(sim: Sim, d: ScienceData, eff: number, how: string): number {
  if (d.exp === 'survey') sim.u.flags['survey:' + d.subject.split('@')[1].split(':')[0]] = sim.u.ut;
  const s = sim.u.science,
    done = s.subjects[d.subject] ?? 0,
    gain = d.value * (1 - done) * eff;
  s.subjects[d.subject] = done + (1 - done) * eff;
  s.total += gain;
  s.log.push({ ut: sim.u.ut, title: d.title, value: gain, how });
  return gain;
}
export function transmit(sim: Sim, v: Vessel): string {
  if (!v.link.ok) return 'No signal: cannot transmit.';
  const lines: string[] = [];
  for (const p of v.parts) {
    const keep: ScienceData[] = [];
    for (const d of p.data) {
      const e = EXPERIMENTS[d.exp];
      if (total(v, 'ec') < e.ec) {
        lines.push(`${d.title}: needs ${e.ec} ec, only ${total(shown(v), 'ec').toFixed(0)} aboard. Kept.`);
        keep.push(d);
        continue;
      }
      draw(v, 'ec', e.ec);
      lines.push(`${d.title}: +${credit(sim, d, e.tx, 'transmitted').toFixed(1)} science.`);
    }
    p.data = keep;
  }
  if (lines.length) sim.event(v, 'transmit', `${v.name} transmitted ${lines.length} result(s).`);
  return lines.length ? lines.join('\n') : 'No stored data.';
}

// ---- Crew ---------------------------------------------------------------------------

export function evaAllowed(u: Universe, v: Vessel): string | null {
  const b = bodyOf(u, v);
  if (v.throttle > 0) return 'EVA is not possible while the engine is running.';
  if (!v.ground && b.atm && altitude(u, v) < b.atm.height) return 'EVA is not possible while flying in an atmosphere.';
  return null;
}
export function moveCrew(sim: Sim, from: Vessel, name: string, to: Vessel, part?: string): string {
  const u = sim.u,
    seatOf = from.parts.find((p) => p.crew.includes(name));
  if (!seatOf) throw new Error(`${name} is not aboard ${from.name}. Aboard: ${crewOf(from).join(', ') || 'nobody'}.`);
  const free = to.parts.filter((p) => (def(p).crew ?? 0) > p.crew.length && (!part || p.id === part) && p !== seatOf)[0];
  if (part && !to.parts.some((p) => p.id === part))
    throw new Error(
      `No part '${part}' on ${to.name}. Parts with seats: ${to.parts
        .filter((p) => def(p).crew)
        .map((p) => p.id)
        .join(', ')}.`,
    );
  if (!free) throw new Error(`No free seat ${part ? `in ${part} ` : ''}on ${to.name}.`);
  if (from !== to) {
    const why = evaAllowed(u, from) ?? evaAllowed(u, to);
    if (why) throw new Error(why);
    const gap = from.body === to.body ? len(sub(to.r, from.r)) : Infinity,
      rel = len(sub(to.v, from.v));
    if (gap > 200 || (rel > 2 && !(from.ground && to.ground)))
      throw new Error(
        `EVA transfer needs the vessels within 200 m and 2 m/s; they are ${gap < 1e7 ? gap.toFixed(0) + ' m' : 'far'} apart at ${rel.toFixed(1)} m/s.`,
      );
  }
  seatOf.crew = seatOf.crew.filter((c) => c !== name);
  free.crew.push(name);
  u.crew[name] = { ...u.crew[name], status: 'aboard', vessel: to.id };
  // Samples travel with the crew member.
  if (from !== to) {
    free.data.push(...seatOf.data.filter((d) => !free.data.some((x) => x.subject === d.subject)));
    seatOf.data = [];
  }
  sim.touch(from);
  sim.touch(to);
  const msg = `${name} moved to ${free.id} on ${to.name}.`;
  sim.event(to, 'crew_transfer', msg);
  return msg;
}

export function recover(sim: Sim, v: Vessel): string {
  const u = sim.u,
    b = bodyOf(u, v);
  if (b.id !== u.sys.home || !v.ground)
    throw new Error(`Recovery needs the vessel landed or splashed down on ${u.sys.bodies[u.sys.home].name}.`);
  const dir = norm(toFixed(b, v.r, u.ut)),
    arc = Math.acos(clamp(dir[0], -1, 1)) * b.radius,
    k = clamp(0.98 - arc / 2.2e6, 0.1, 0.98),
    refund = v.parts.reduce((s, p) => s + def(p).cost, 0) * k;
  let sci = 0;
  for (const p of v.parts) for (const d of p.data) sci += credit(sim, d, 1, 'returned');
  const crew = crewOf(v),
    health = Object.fromEntries(
      crew.map((c) => [c, 1 - 0.5 * Math.min(1, (u.crew[c].hungry ?? 0) / (2 * DAY)) - 0.4 * Math.min(1, (u.crew[c].dose ?? 0) / 8)]),
    ),
    been = Object.fromEntries(crew.map((c) => [c, u.crew[c].been ?? {}]));
  for (const c of crew) u.crew[c] = { name: c, role: u.crew[c].role, status: 'recovered', ...(u.crew[c].guest ? { guest: true } : {}) };
  if (v.launched !== null) u.recoveries.push({ ut: u.ut, vessel: v.id, crew, visited: [...v.visited], launched: v.launched, been, health });
  u.recovered += refund;
  u.flags[`recovered:${v.id}`] = u.ut;
  if (v.launched !== null) for (const x of v.visited) u.flags[`returned:${x}`] = u.ut;
  if (crew.length && v.launched !== null)
    for (const x of Object.values(been).flatMap((l) => Object.keys(l))) u.flags[`crew_returned:${x}`] = u.ut;
  sim.remove(v);
  const msg = `Recovered ${v.name}: ${refund.toFixed(0)} funds, ${sci.toFixed(1)} science${crew.length ? ', crew ' + crew.join(', ') + ' safe' : ''}.`;
  sim.event(v, 'recovered', msg, true);
  return msg;
}

// ---- Surface work ----------------------------------------------------------------------

export function surfaceWork(sim: Sim, v: Vessel, dt: number): void {
  const u = sim.u,
    b = bodyOf(u, v),
    g = v.ground;
  for (const p of v.parts) {
    const d = def(p);
    if (!p.on) continue;
    if (d.drill && p.dep && g && !g.splash) {
      const f = dt > 0 ? Math.min(1, total(v, 'ec') / (5 * dt)) : 0;
      draw(v, 'ec', 5 * dt * f);
      store(v, 'ore', d.drill * richness(b, g.dir) * dt * f);
    }
    if (d.refine) {
      const room = capacity(v, 'methalox') - total(v, 'methalox'),
        ore = Math.min(d.refine * dt, total(v, 'ore'), room / 0.9),
        f = Math.min(1, total(v, 'ec') / (8 * dt));
      if (ore > 0) {
        draw(v, 'ore', ore * f);
        draw(v, 'ec', 8 * dt * f);
        store(v, 'methalox', ore * f * 0.9);
        if (b.id !== u.sys.home) u.flags.refined = (u.flags.refined ?? 0) + ore * f * 0.9;
      }
    }
  }
  if (!v.drive || !g) return;
  const goal = latLonDir(v.drive.lat, v.drive.lon),
    left = Math.acos(clamp(dot(goal, g.dir), -1, 1)) * b.radius,
    ec = 1.5 * dt;
  const stop = (m: string): void => {
    v.drive = null;
    sim.event(v, 'drive_stopped', `${v.name}: ${m}`, true);
  };
  if (total(v, 'ec') < ec) return stop('drive stopped, battery empty.');
  const go = Math.min(left, v.drive.speed * dt),
    axis = norm(cross(g.dir, goal)),
    a = go / b.radius;
  if (left > 0.5) {
    const next = norm(add(scale(g.dir, Math.cos(a)), scale(cross(axis, g.dir), Math.sin(a))));
    if (b.ocean && terrain(b, next) < 0) return stop('drive stopped at the shoreline.');
    g.rad += surfaceHeight(b, next) - surfaceHeight(b, g.dir);
    g.dir = next;
    // Keep the vessel upright on its new local vertical.
    sim.level(v);
  }
  draw(v, 'ec', ec);
  if (left - go < 0.5) stop(`arrived at ${v.drive.lat.toFixed(3)}, ${v.drive.lon.toFixed(3)}.`);
}
export { DEG };
