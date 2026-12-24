import { type V3, add, clamp, dot, len, madd, norm, qconj, qrot, scale, sub } from './vec.ts';
import { air, latLon, surfaceHeight, toFixed } from './bodies.ts';
import { compile } from './expr.ts';
import { kepler, orbitInfo, timeToRadius } from './orbit.ts';
import type { Autopilot, Node, Universe, Vessel } from './types.ts';
import { analyse, burns, def, dropped, massProps, netThrust, topo } from './vessel.ts';
import {
  agl,
  airflow,
  airspeed,
  fromPitchHeading,
  pitchHeading,
  altitude,
  axes,
  bodyOf,
  orbitFrame,
  orbitOf,
  portPose,
  portSide,
  relTarget,
  stopAgl,
  targetDir,
  VARS,
} from './telemetry.ts';
import type { Sim } from './sim.ts';
import { shown, sight } from './instruments.ts';
import { fireStage, separate } from './structure.ts';
import { planIntercept, closestApproach } from './planner.ts';
import { runAll } from './operations.ts';

export function setAttitude(v: Vessel, mode: string, extra: Partial<NonNullable<Vessel['att']>> = {}): void {
  if (mode === 'free') {
    v.att = null;
    v.settled = true;
    return;
  }
  const same = v.att && v.att.mode === mode && v.att.pitch === extra.pitch && v.att.heading === extra.heading && v.att.vec === extra.vec;
  if (!same) {
    v.att = { mode, ...extra };
    v.settled = false;
  }
}

/** Delta-v of a node as an inertial vector, evaluated on the orbit it applies to. */
export function nodeVector(
  mu: number,
  r: V3,
  v: V3,
  t: number,
  n: Pick<Node, 'ut' | 'prograde' | 'normal' | 'radial'>,
): { dv: V3; r: V3; v: V3 } {
  const s = kepler(mu, r, v, n.ut - t),
    f = orbitFrame(s.r, s.v);
  return { dv: add(add(scale(f.P, n.prograde), scale(f.N, n.normal)), scale(f.R, n.radial)), r: s.r, v: s.v };
}

/** Seconds of full-throttle burn for dv with staging, and whether enough is aboard. */
export function burnTime(v: Vessel, dv: number): { t: number; ok: boolean; available: number } {
  const st = analyse(shown(v), true),
    available = st.reduce((s, x) => s + x.dvVac, 0);
  let t = 0,
    left = dv;
  for (const s of st) {
    if (s.dvVac <= 0) continue;
    if (s.dvVac >= left)
      return {
        t: t + s.burnTime * ((1 - Math.exp((-left * Math.log(s.massStart / s.massEnd)) / s.dvVac)) / (1 - s.massEnd / s.massStart)),
        ok: true,
        available,
      };
    t += s.burnTime;
    left -= s.dvVac;
  }
  return { t, ok: false, available };
}

/**
 * True when spent engines or empty drop tanks should be discarded and a later stage has an engine.
 * An engine is out when its chamber pressure is gone; tanks are judged by their gauges.
 */
export function shouldStage(v: Vessel): boolean {
  const t = topo(v),
    m = shown(v);
  if (
    !v.stages.length ||
    !v.stages.some((s) =>
      s.some((id) => {
        const p = t.byId.get(id);
        return p && def(p).engine;
      }),
    )
  )
    return false;
  const live = new Set(burns(v, 1, 0).map((b) => b.e)),
    lit = t.engines.filter((e) => e.on);
  if (!live.size) return true;
  const gone = v.stages[0].flatMap((id) => {
    const p = t.byId.get(id);
    return p && def(p).decouple ? dropped(v, p) : [];
  });
  const firing = gone.filter((p) => live.has(p));
  // One booster of a group is out: drop the group before uneven thrust turns the rocket.
  if (
    firing.length &&
    firing.every((p) => (p.res.solid ?? 0) < 0.08 * (p.cap.solid ?? 0)) &&
    gone.some((p) => lit.includes(p) && !live.has(p))
  )
    return true;
  if (firing.length) return false;
  if (gone.some((p) => lit.includes(p))) return true;
  const drop = new Set(gone.map((p) => p.id)),
    tanks = m.parts.filter((p) => p.cap.methalox && drop.has(p.id));
  return v.fuelLines.length > 0 && tanks.length > 0 && tanks.every((p) => (p.res.methalox ?? 0) < 1e-6);
}
function autoStage(sim: Sim, v: Vessel): void {
  if (v.throttle > 0 && shouldStage(v) && sim.u.ut - (sim.u.flags['stage:' + v.id] ?? -9) > 0.6) {
    sim.u.flags['stage:' + v.id] = sim.u.ut;
    fireStage(sim, v);
  }
}

export function act(sim: Sim, v: Vessel, a: string): void {
  const [k, arg] = a.split(/:(.*)/s),
    part = (): (typeof v.parts)[number] | undefined => v.parts.find((p) => p.id === arg);
  const each = (f: (p: (typeof v.parts)[number]) => void): void => {
    const low = topo(v).bottomZ;
    v.parts.forEach(f);
    v.rev++;
    // Legs moved on the ground raise or lower the vessel.
    if (v.ground && !v.ground.tipped) {
      v.ground.rad += low - topo(v).bottomZ;
      sim.pin(v);
    }
  };
  switch (k) {
    case 'stage':
      fireStage(sim, v);
      break;
    case 'cutoff':
      v.throttle = 0;
      break;
    case 'legs_down':
    case 'legs_up':
      each((p) => {
        if (def(p).leg && !def(p).wheel) p.dep = k === 'legs_down' ? 1 : 0;
      });
      break;
    case 'solar_open':
    case 'solar_close':
      each((p) => {
        if (def(p).solar && def(p).deploys) p.dep = k === 'solar_open' ? 1 : 0;
      });
      break;
    case 'antennas':
      each((p) => {
        if (def(p).antenna) p.dep = 1;
      });
      break;
    case 'chutes':
      each((p) => {
        if (def(p).chute && p.dep === 0) p.used = true;
      });
      break;
    case 'cut_chutes':
      each((p) => {
        if (def(p).chute && p.dep > 0) p.dep = 3;
      });
      break;
    case 'rcs_on':
      v.rcs = true;
      break;
    case 'rcs_off':
      v.rcs = false;
      break;
    case 'science':
      runAll(sim, v);
      break;
    case 'activate': {
      const p = part();
      if (p) p.on = true;
      if (v.launched === null) {
        v.launched = sim.u.ut;
        sim.u.launches++;
      }
      break;
    }
    case 'shutdown': {
      const p = part();
      if (p && def(p).engine?.fuel !== 'solid') p.on = false;
      break;
    }
    case 'separate': {
      const p = part();
      if (p) separate(sim, v, p);
      break;
    }
    case 'execute_node':
      if (sim.u.mission.assist !== 'manual') startNode(sim, v);
      break;
    case 'pause':
      sim.event(v, 'program_pause', `${v.name}: program requested a pause.`, true);
      break;
    case 'end':
      if (v.prog) v.prog.done = true;
      break;
    case 'translate': {
      const [f, r, t] = (arg ?? '').split(';').map((e) => clamp(evalOn(sim.u, v, e), -50, 50));
      if ([f, r, t].every(Number.isFinite)) {
        v.rcs = true;
        v.push = [r, t, f];
      } else if (!('nopush:' + v.id in sim.u.flags)) {
        sim.u.flags['nopush:' + v.id] = sim.u.ut;
        sim.event(v, 'program_warning', `${v.name}: translate skipped because a value is undefined (no target set?).`);
      }
      break;
    }
    case 'set': {
      const [n, e] = (arg ?? '').split(/=(.*)/s);
      if (v.prog) v.prog.vars[n] = evalOn(sim.u, v, e);
      break;
    }
  }
  sim.touch(v);
}

export function evalOn(u: Universe, v: Vessel, src: string | number): number {
  return compile(src).run((n) => {
    if (n in VARS) return VARS[n][1](u, v);
    return v.prog?.vars[n] ?? 0;
  });
}

/** Direction of the next planned burn, evaluated where it takes place. */
export function nodeAim(u: Universe, v: Vessel): V3 | null {
  const n = v.nodes[0];
  return n ? norm(nodeVector(bodyOf(u, v).mu, v.r, v.v, u.ut, n).dv) : null;
}

function runProgram(sim: Sim, v: Vessel): void {
  const p = v.prog!,
    u = sim.u,
    src = p.src;
  if (p.done) return;
  (src.triggers ?? []).forEach((t, i) => {
    if (p.done || (!t.repeat && p.fired[i] >= 0) || (t.repeat && u.ut - p.fired[i] < 0.6 && p.fired[i] >= 0)) return;
    if (evalOn(u, v, t.when)) {
      p.fired[i] = u.ut;
      for (const a of t.do) act(sim, v, a);
    }
  });
  if (src.autostage) autoStage(sim, v);
  for (let guard = 0; guard < 60 && !p.done; guard++) {
    const ph = src.phases[p.phase],
      fresh = p.tPhase < 0;
    if (fresh) {
      p.tPhase = u.ut;
      sim.event(v, 'program', `${v.name}: phase ${p.phase} ${ph.name ?? ''}`.trim());
      for (const a of ph.do ?? []) act(sim, v, a);
      if (p.done || v.prog !== p) return;
    }
    // A running autopilot (for example a node burn) owns throttle and attitude.
    if (!v.ap) {
      if (ph.throttle !== undefined) {
        const k = clamp(evalOn(u, v, ph.throttle), 0, 1);
        v.throttle = Number.isFinite(k) ? k : 0;
      }
      if (ph.attitude && ph.attitude !== 'pitch_heading')
        setAttitude(
          v,
          ph.attitude,
          ph.attitude === 'hold'
            ? { vec: v.att?.mode === 'hold' ? v.att.vec : sight(v) }
            : ph.attitude === 'node'
              ? { vec: v.att?.mode === 'node' && !fresh ? v.att.vec : (nodeAim(u, v) ?? sight(v)) }
              : {},
        );
      else if (ph.pitch !== undefined || ph.heading !== undefined) {
        const pitch = ph.pitch === undefined ? (v.att?.pitch ?? 90) : evalOn(u, v, ph.pitch),
          heading = ph.heading === undefined ? (v.att?.heading ?? 90) : evalOn(u, v, ph.heading);
        if (v.att?.mode === 'pitch_heading') {
          if (Math.abs(v.att.pitch! - pitch) + Math.abs(v.att.heading! - heading) > 0.05) v.settled = false;
          v.att.pitch = pitch;
          v.att.heading = heading;
        } else setAttitude(v, 'pitch_heading', { pitch, heading });
      }
    }
    // Checked after the phase has given its orders, so conditions such as pointing_error refer to them.
    if (ph.until !== undefined && evalOn(u, v, ph.until)) {
      p.phase++;
      p.tPhase = -1;
      if (p.phase >= src.phases.length) {
        p.done = true;
        sim.event(
          v,
          'program_done',
          `${v.name}: program finished; throttle ${v.throttle.toFixed(2)}, attitude ${v.att?.mode ?? 'free'}.`,
          true,
        );
      }
      continue;
    }
    return;
  }
}

// ---- Burns -------------------------------------------------------------

function aimBurn(sim: Sim, v: Vessel, ap: Autopilot, dv: V3, centre: number): void {
  const need = burnTime(v, len(dv)),
    half = burnTime(v, len(dv) / 2).t;
  ap.vec = dv;
  ap.data.total = len(dv);
  ap.data.start = Math.max(sim.u.ut, centre - half);
  ap.data.dur = need.t;
  ap.data.lit = 0;
  ap.data.thrust = sim.u.ut;
  setAttitude(v, 'hold', { vec: norm(dv) });
}
/** Runs an aimed burn. Returns 1 when finished, -1 on failure, 0 while running. */
function runBurn(sim: Sim, v: Vessel, ap: Autopilot): number {
  const u = sim.u,
    d = ap.data,
    rem = ap.vec!,
    left = len(rem);
  if (u.ut < d.start - 1e-6) {
    v.throttle = 0;
    return 0;
  }
  const dir = norm(rem),
    nose = sight(v),
    m = shown(v),
    fine = Math.min(d.total * 0.02, 1.5);
  if (left < 0.04 || (d.lit && dot(rem, v.att?.vec ?? dir) <= 0)) {
    v.throttle = 0;
    return 1;
  }
  if (left > fine && v.att?.vec && dot(dir, v.att.vec) < 0.99999) v.att = { mode: 'hold', vec: dir };
  if (dot(nose, dir) < (d.lit ? 0.94 : 0.9986) && left > fine) {
    v.throttle = 0;
    if (u.ut - d.start > 900) {
      ap.note = 'could not point at the burn direction (no control authority?)';
      return -1;
    }
    return 0;
  }
  const atm = air(bodyOf(u, v), altitude(u, v)).p / 101325,
    // Without chamber pressure there is no thrust, whatever the gauges promise.
    max = m === v || burns(v, 1, atm).length ? netThrust(burns(m, 1, atm)) : 0;
  if (max <= 0) {
    v.throttle = 1;
    const stages = v.stages.length;
    if (ap.autoStage) autoStage(sim, v);
    if (v.stages.length < stages) {
      d.thrust = u.ut;
      return 0;
    }
    if (u.ut - d.thrust > 8) {
      v.throttle = 0;
      ap.note = `no thrust with ${left.toFixed(1)} m/s remaining (out of propellant, or engine not staged)`;
      return -1;
    }
    return 0;
  }
  if (ap.autoStage) autoStage(sim, v);
  d.lit = 1;
  d.thrust = u.ut;
  v.throttle = clamp(left / ((max / massProps(m).m) * 0.6), 0.005, 1);
  return 0;
}

export function startNode(sim: Sim, v: Vessel, id?: number): string {
  const n = id === undefined ? v.nodes[0] : v.nodes.find((x) => x.id === id);
  if (!n) return 'No node to execute.';
  const ap: Autopilot = { kind: 'node', phase: 'burn', data: {}, autoStage: true };
  aimBurn(sim, v, ap, nodeVector(bodyOf(sim.u, v).mu, v.r, v.v, sim.u.ut, n).dv, n.ut);
  ap.data.node = n.id;
  v.ap = ap;
  sim.touch(v);
  return `Burn of ${ap.data.total.toFixed(1)} m/s starts at UT ${ap.data.start.toFixed(0)} and lasts about ${ap.data.dur.toFixed(0)} s.`;
}

function finish(sim: Sim, v: Vessel, msg: string, ok = true): void {
  const k = v.ap!.kind;
  v.ap = null;
  v.throttle = 0;
  v.push = null;
  sim.touch(v);
  sim.event(v, ok ? 'autopilot_done' : 'autopilot_failed', `${v.name}: ${k} ${ok ? 'complete' : 'FAILED'}. ${msg}`, true);
}

const describe = (u: Universe, v: Vessel): string => {
  const o = orbitOf(u, v),
    R = bodyOf(u, v).radius;
  return `Orbit ${((o.pe - R) / 1000).toFixed(1)} x ${Number.isFinite(o.ap) ? ((o.ap - R) / 1000).toFixed(1) : 'escape'} km about ${bodyOf(u, v).name}.`;
};

function runAutopilot(sim: Sim, v: Vessel): void {
  const u = sim.u,
    ap = v.ap!,
    b = bodyOf(u, v),
    d = ap.data;
  switch (ap.kind) {
    case 'node': {
      const s = runBurn(sim, v, ap);
      if (!s) return;
      const left = len(ap.vec!);
      if (s > 0) v.nodes = v.nodes.filter((n) => n.id !== d.node);
      finish(sim, v, s > 0 ? `Residual ${left.toFixed(2)} m/s. ${describe(u, v)}` : ap.note!, s > 0);
      return;
    }
    case 'ascent':
      return ascent(sim, v, ap);
    case 'land':
      return land(sim, v, ap);
    case 'match': {
      if (!relTarget(u, v)) return finish(sim, v, 'The target is gone.', false);
      if (ap.phase === 'start') {
        const t = relTarget(u, v)!;
        aimBurn(sim, v, ap, t.v, u.ut);
        ap.phase = 'burn';
      }
      const s = runBurn(sim, v, ap);
      if (s)
        finish(
          sim,
          v,
          s > 0 ? `Relative speed ${len(relTarget(u, v)!.v).toFixed(2)} m/s at ${len(relTarget(u, v)!.r).toFixed(0)} m.` : ap.note!,
          s > 0,
        );
      return;
    }
    case 'rendezvous':
      return rendezvous(sim, v, ap);
    case 'dock':
      return docking(sim, v, ap);
  }
  void d;
  void b;
}

function ascent(sim: Sim, v: Vessel, ap: Autopilot): void {
  const u = sim.u,
    m = shown(v),
    b = bodyOf(u, v),
    d = ap.data,
    alt = altitude(u, v),
    o = orbitOf(u, v),
    top = b.atm?.height ?? 0;
  if (ap.phase === 'climb') {
    if (v.launched === null || !topo(v).engines.some((e) => e.on)) {
      v.throttle = 1;
      fireStage(sim, v);
    }
    autoStage(sim, v);
    const s = airspeed(u, v),
      speed = len(s),
      up = norm(v.r),
      g = b.mu / dot(v.r, v.r);
    const lat = latLon(b, v.r, u.ut).lat * (Math.PI / 180),
      ci = clamp(Math.cos(d.inc) / Math.max(1e-6, Math.cos(lat)), -1, 1);
    const az = Math.asin(ci),
      vo = Math.sqrt(b.mu / (b.radius + d.apo)),
      spin = ((2 * Math.PI) / b.rotPeriod) * b.radius * Math.cos(lat);
    const heading = (Math.atan2(vo * Math.sin(az) - spin, vo * Math.cos(az) * (d.south ? -1 : 1)) * 180) / Math.PI;
    const start = top ? 600 : 50,
      end = top ? top * 0.72 : Math.min(d.apo * 0.6, b.relief + 3000),
      h0 = (d.h0 ??= alt);
    let pitch = 90 * (1 - Math.pow(clamp((alt - h0 - start) / (end - start), 0, 1), top ? 0.6 : 0.52));
    if (top) pitch = Math.max(pitch, alt < top * 0.8 ? 4 : 0);
    const q = 0.5 * air(b, alt).rho * speed * speed;
    if (q > 3000 && speed > 80) {
      const fpa = Math.asin(clamp(dot(s, up) / speed, -1, 1)) * (180 / Math.PI);
      pitch = clamp(pitch, fpa - 4, fpa + 4);
    }
    // Hold the nose up if the vessel is falling back before reaching the target.
    if (dot(v.v, up) < 0 && alt < d.apo * 0.9 && o.pe < b.radius) pitch = Math.max(pitch, 25);
    let aim = { pitch, heading };
    if (q > 3000 && speed > 80) {
      // Keep the angle of attack small in the actual airflow, which winds turn away from the flight path.
      const f = norm(airflow(u, v)),
        want = fromPitchHeading(v.r, pitch, heading),
        off = Math.acos(clamp(dot(f, want), -1, 1)),
        max = (u.realism.winds ? 3.5 : 180) * (Math.PI / 180);
      if (off > max) aim = pitchHeading(v.r, norm(add(f, scale(norm(sub(want, scale(f, dot(f, want)))), Math.tan(max)))));
    }
    if (v.att?.mode === 'pitch_heading') {
      v.att.pitch = aim.pitch;
      v.att.heading = aim.heading;
    } else setAttitude(v, 'pitch_heading', aim);
    const atm = air(b, alt).p / 101325,
      maxA = m === v || burns(v, 1, atm).length ? netThrust(burns(m, 1, atm)) / massProps(m).m : 0;
    let thr = top && alt < top * 0.5 && maxA > 0 ? clamp((2.1 * g) / maxA, 0.2, 1) : 1;
    // Climb and ease off before anything burns through.
    const hot = v.parts.reduce((m, p) => Math.max(m, p.temp / def(p).maxTemp), 0);
    if (top && hot > 0.8) {
      thr *= 0.35;
      v.att!.pitch = Math.max(v.att!.pitch!, 20);
    }
    const gap = b.radius + d.apo - o.ap;
    thr = Math.min(thr, clamp(gap / 4000, 0.05, 1));
    v.throttle = thr;
    if (o.ap >= b.radius + d.apo) {
      v.throttle = 0;
      ap.phase = 'coast';
      setAttitude(v, top ? 'surface_prograde' : 'prograde');
    }
    if (maxA <= 0 && !shouldStage(v)) finish(sim, v, `Out of propellant at ${(alt / 1000).toFixed(1)} km. ${describe(u, v)}`, false);
    return;
  }
  if (ap.phase === 'coast') {
    if (alt < top) {
      if (b.radius + d.apo - o.ap > 1500 && v.settled) v.throttle = 0.15;
      else v.throttle = 0;
      return;
    }
    v.throttle = 0;
    const at = Math.min(o.tAp, o.period - o.tAp < 20 ? 0 : o.tAp),
      s = kepler(b.mu, v.r, v.v, at),
      f = orbitFrame(s.r, s.v);
    const want = Math.sqrt(b.mu / len(s.r)),
      up = norm(s.r),
      horiz = norm(sub(s.v, scale(up, dot(s.v, up))));
    void f;
    aimBurn(sim, v, ap, sub(scale(horiz, want), s.v), u.ut + at);
    ap.phase = 'circularise';
    return;
  }
  const s = runBurn(sim, v, ap);
  if (s) finish(sim, v, s > 0 ? describe(u, v) : `${ap.note} ${describe(u, v)}`, s > 0);
}

/** Where the current trajectory meets the surface, ignoring air; null when it does not. */
export function impact(u: Universe, v: Vessel, vel: V3 = v.v, r: V3 = v.r, t = u.ut): { ut: number; lat: number; lon: number } | null {
  const b = bodyOf(u, v),
    o = orbitInfo(b.mu, r, vel, t);
  let h = 0,
    ut = t,
    at = r;
  for (let i = 0; i < 4; i++) {
    const dt = timeToRadius(o, b.radius + h, false);
    if (dt === null) return null;
    ut = t + dt;
    at = kepler(b.mu, r, vel, dt).r;
    h = surfaceHeight(b, norm(toFixed(b, at, ut)));
  }
  return { ut, ...latLon(b, at, ut) };
}

/** Engines with a throttle floor cannot run gently: switch them off well below it and on again above it. */
function pulse(v: Vessel, want: number): number {
  if (!v.strict) return want;
  const on = topo(v).engines.filter((e) => e.on && !e.fault),
    min = Math.max(0, ...on.map((e) => def(e).engine!.min ?? 0));
  return want < min * (v.throttle > 0 ? 0.45 : 1.25) ? 0 : want;
}

function land(sim: Sim, v: Vessel, ap: Autopilot): void {
  const u = sim.u,
    m = shown(v),
    b = bodyOf(u, v),
    d = ap.data,
    up = norm(v.r),
    alt = altitude(u, v),
    top = b.atm?.height ?? 0;
  if (ap.phase === 'start') {
    const o = orbitOf(u, v),
      goal = b.radius + (top ? top * 0.4 : -0.14 * b.radius);
    if (o.pe <= b.radius + (top ? top * 0.55 : -0.02 * b.radius)) {
      ap.phase = 'coast';
    } else {
      const burn = (r: V3, vel: V3): V3 => {
        const rm = len(r),
          hv = norm(sub(vel, scale(norm(r), dot(vel, norm(r))))),
          want = Math.sqrt((2 * b.mu * goal) / (rm * (rm + goal)));
        return sub(scale(hv, want), vel);
      };
      let when = 0;
      if (Number.isFinite(d.lat) && Number.isFinite(o.period)) {
        let best = Infinity;
        for (let i = 0; i < 720; i++) {
          const dt = 60 + (i / 360) * o.period,
            s = kepler(b.mu, v.r, v.v, dt),
            hit = impact(u, v, add(s.v, burn(s.r, s.v)), s.r, u.ut + dt);
          if (!hit) continue;
          const lead = top
            ? 0
            : (len(s.v) ** 2 / (2 * Math.max(1, netThrust(burns(m, 1, 0)) / massProps(m).m)) / b.radius) * (180 / Math.PI) * 0.5;
          const dl = Math.abs(((hit.lon - lead - d.lon + 540) % 360) - 180) * Math.cos((d.lat * Math.PI) / 180),
            e = Math.hypot(dl, hit.lat - d.lat);
          if (e < best) {
            best = e;
            when = dt;
          }
        }
      }
      const s = kepler(b.mu, v.r, v.v, when);
      aimBurn(sim, v, ap, burn(s.r, s.v), u.ut + when);
      ap.phase = 'deorbit';
    }
  }
  if (ap.phase === 'deorbit') {
    const s = runBurn(sim, v, ap);
    if (s < 0) return finish(sim, v, ap.note!, false);
    if (!s) return;
    ap.phase = 'coast';
  }
  const atm = air(b, alt).p / 101325,
    power = m === v || burns(v, 1, atm).length ? netThrust(burns(m, 1, atm)) / massProps(m).m : 0,
    g = b.mu / dot(v.r, v.r);
  if (top) {
    if (alt < top)
      for (const c of topo(v).chutes)
        if (c.dep === 0 && !c.used) {
          c.used = true;
          v.rev++;
        }
    if (alt < 6000)
      for (const p of v.parts)
        if (def(p).leg && !p.dep) {
          p.dep = 1;
          v.rev++;
        }
  } else if (alt < b.relief + 8000)
    for (const p of v.parts)
      if (def(p).leg && !p.dep) {
        p.dep = 1;
        v.rev++;
      }
  const s = airspeed(u, v),
    speed = len(s);
  if (ap.phase === 'coast') {
    setAttitude(v, 'surface_retrograde');
    v.throttle = 0;
    if (power > g * 1.05 && (!top || (alt < 8000 && speed < 900)) && stopAgl(u, v) < 90 + speed * 0.35) ap.phase = 'brake';
    return;
  }
  const h = agl(u, v),
    vs = dot(s, up);
  if (ap.phase === 'brake') {
    setAttitude(v, 'surface_retrograde');
    const margin = stopAgl(u, v);
    v.throttle = v.settled || dot(sight(v), s) < -0.95 * speed ? pulse(v, clamp(1 - (margin - 80) / (60 + 0.12 * h), 0, 1)) : 0;
    if (ap.autoStage) autoStage(sim, v);
    if (speed < 5 || h < 25) ap.phase = 'final';
    return;
  }
  const side = sub(s, scale(up, vs)),
    drift = len(side);
  // Hold height until sideways motion is gone, then descend.
  const down = -clamp((drift > 1 ? h - 15 : h) * 0.13, drift > 1 ? 0 : 0.8, 14),
    az = clamp(g + (down - vs) * 1.4, 0.1 * g, 3 * g);
  let lat = scale(side, -0.6);
  const most = az * (top ? 0.32 : 0.6);
  if (len(lat) > most) lat = scale(norm(lat), most);
  const want = add(scale(up, az), lat);
  v.att = { mode: 'hold', vec: norm(want) };
  if (ap.autoStage) autoStage(sim, v);
  v.throttle = power > 0 ? pulse(v, clamp(len(want) / power, 0, 1)) : 0;
}

function rendezvous(sim: Sim, v: Vessel, ap: Autopilot): void {
  const u = sim.u,
    d = ap.data,
    t = relTarget(u, v),
    o = u.vessels.find((x) => x.id === v.target?.id);
  if (!t || !o || o.body !== v.body || o.ground) return finish(sim, v, 'Target is not in flight in the same sphere of influence.', false);
  const gap = len(t.r),
    rel = len(t.v);
  if (ap.phase === 'plan') {
    if (gap < 3000) {
      ap.phase = 'match';
      return;
    }
    const p = planIntercept(u, v, o, Number.isFinite(d.within) ? d.within : Infinity);
    if (!p) return finish(sim, v, 'No intercept found.', false);
    const n = nodeVector(bodyOf(u, v).mu, v.r, v.v, u.ut, p.node);
    aimBurn(sim, v, ap, n.dv, p.node.ut);
    ap.phase = 'transfer';
    d.tca = p.arrive;
    return;
  }
  if (ap.phase === 'transfer' || ap.phase === 'matching' || ap.phase === 'closing') {
    const s = runBurn(sim, v, ap);
    if (s < 0) return finish(sim, v, ap.note!, false);
    if (s) {
      if (ap.phase === 'matching') {
        ap.phase = 'match';
        if ((d.rounds = (d.rounds ?? 0) + 1) > 25) return finish(sim, v, `Could not close below ${gap.toFixed(0)} m.`, false);
      } else {
        ap.phase = 'drift';
        const c = closestApproach(u, v, o, ap.data.tca ? Math.max(60, (ap.data.tca - u.ut) * 1.6) : 400);
        d.tca = c.ut;
        d.miss = c.dist;
      }
    }
    return;
  }
  if (ap.phase === 'drift') {
    v.throttle = 0;
    setAttitude(v, 'target_retrograde');
    const lead = burnTime(v, rel).t / 2 + 1;
    if (u.ut >= d.tca - lead || (gap < 70 && rel < 15) || gap < 40 + rel * lead * 1.2) {
      aimBurn(sim, v, ap, t.v, u.ut);
      ap.phase = 'matching';
    }
    return;
  }
  // match: decide whether another approach leg is needed.
  if (rel > 0.4) {
    aimBurn(sim, v, ap, t.v, u.ut);
    ap.phase = 'matching';
    return;
  }
  if (gap < 90) return finish(sim, v, `Holding ${gap.toFixed(0)} m from ${o.name}, relative speed ${rel.toFixed(2)} m/s.`);
  const speed = clamp(gap / 80, 0.8, 25),
    dir = norm(t.r);
  aimBurn(sim, v, ap, add(scale(dir, speed), t.v), u.ut);
  d.tca = u.ut + Math.max(5, (gap - 50) / speed);
  ap.phase = 'closing';
}

function docking(sim: Sim, v: Vessel, ap: Autopilot): void {
  const u = sim.u,
    o = u.vessels.find((x) => x.id === v.target?.id),
    mine = v.parts.find((p) => def(p).port && p.id === ap.note),
    theirs = o && v.target?.port ? portPose(o, v.target.port) : null;
  if (!o || !mine || !theirs) return finish(sim, v, 'Target or port no longer available.', false);
  v.rcs = true;
  setAttitude(v, 'hold', { vec: v.att?.mode === 'hold' && ap.data.aim ? v.att.vec : scale(theirs.axis, -portSide(v, mine.id)) });
  ap.data.aim = 1;
  const seen = shown(v),
    me = portPose(seen, mine.id)!,
    d = sub(theirs.r, me.r),
    a = theirs.axis,
    s = -dot(d, a),
    lat = add(d, scale(a, s)),
    l = len(lat),
    rel = sub(v.v, o.v);
  const from = scale(d, -1),
    size = topo(o).topZ - topo(o).bottomZ + topo(v).topZ - topo(v).bottomZ;
  let want: V3;
  const go = (p: V3, max: number): V3 => {
    const e = sub(p, from),
      k = len(e);
    return scale(norm(e), Math.min(max, 0.07 * k));
  };
  if (s < 0)
    want =
      l < size * 0.7
        ? go(add(scale(norm(l > 0.1 ? scale(lat, -1) : axes(v.r).north), size), scale(a, s)), 2)
        : go(add(scale(norm(lat), -size), scale(a, 20)), 2);
  else if (l > Math.max(0.3, 0.06 * s)) want = go(scale(a, Math.max(12, Math.min(s, 40))), 1.5);
  else if (!v.settled && s < 6) want = [0, 0, 0];
  else want = add(scale(a, -clamp(0.05 * s, 0.25, 1.2)), scale(lat, 0.12));
  const e = sub(want, rel);
  v.push = len(e) > 0.012 ? qrot(qconj(seen.q), e) : null;
  if (len(e) > 0.012 && !v.parts.some((p) => def(p).rcs)) return finish(sim, v, 'No RCS thrusters aboard.', false);
  if (v.parts.reduce((x, p) => x + (p.res.mono ?? 0), 0) < 0.5) return finish(sim, v, 'Out of monopropellant.', false);
  if (u.ut - (ap.data.t0 ??= u.ut) > 3000) finish(sim, v, 'Timed out.', false);
}

/** Runs program and autopilot logic for the current instant. */
export function guide(sim: Sim, v: Vessel): void {
  if (v.dead || v.kind !== 'craft') {
    v.throttle = 0;
    v.push = null;
    return;
  }
  if (v.prog && !v.prog.done) runProgram(sim, v);
  if (v.ap && sim.u.vessels.includes(v)) runAutopilot(sim, v);
  if (v.ground) v.push = null;
}

/** Sampling interval for conditions while coasting: fine enough for the orbit and for any nearby target. */
export function cadence(u: Universe, v: Vessel): number {
  const t = v.target ? relTarget(u, v) : null;
  return Math.min(
    (0.01 * len(v.r)) / Math.max(1, len(v.v)),
    t ? Math.max(0.2, (0.05 * len(t.r)) / Math.max(0.1, len(t.v))) : Infinity,
    3600,
  );
}
/** Longest coast step that keeps this vessel's guidance responsive. */
export function coastLimit(u: Universe, v: Vessel): number {
  if (v.kind !== 'craft' || v.dead) return Infinity;
  const pace = v.ground ? 60 : cadence(u, v);
  let h = Infinity;
  if (v.prog && !v.prog.done) {
    // A final holding phase with nothing left to watch need not be sampled.
    const p = v.prog,
      ph = p.src.phases[p.phase],
      idle =
        p.tPhase >= 0 &&
        ph?.until === undefined &&
        typeof ph?.throttle !== 'string' &&
        !(p.src.triggers ?? []).some((t, i) => t.repeat || p.fired[i] < 0);
    if (!idle) h = Math.min(h, pace);
  }
  if (v.push) h = Math.min(h, 0.05);
  if (v.ap) {
    if (v.ap.data.start > u.ut) h = Math.min(h, v.ap.data.start - u.ut);
    else if (v.ap.kind === 'land') h = Math.min(h, pace, Math.max(0.1, (0.04 * Math.max(0, altitude(u, v))) / Math.max(1, len(v.v))));
    else if (v.ap.kind === 'rendezvous') {
      const t = relTarget(u, v);
      h = Math.min(h, pace, t ? Math.max(0.1, (0.1 * len(t.r)) / Math.max(0.1, len(t.v))) : 1, Math.max(0.05, (v.ap.data.tca ?? 0) - u.ut));
    } else h = Math.min(h, v.ap.kind === 'dock' ? 0.2 : pace);
  }
  return Math.max(h, 0.02);
}
export { madd, targetDir };
