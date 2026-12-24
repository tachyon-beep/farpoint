import { type V3, add, clamp, cross, dot, len, madd, norm, qconj, qmul, qnorm, qrot, scale, sub } from './vec.ts';
import { air, type Air, spin } from './bodies.ts';
import { windVector } from './environment.ts';
import { G0 } from './parts.ts';
import type { Universe, Vessel } from './types.ts';
import {
  authority,
  type Burn,
  burns,
  consume,
  def,
  draw,
  FIN_SLOPE,
  massProps,
  type MassProps,
  thrustTorque,
  topo,
  total,
} from './vessel.ts';
import { targetDir } from './telemetry.ts';
import { attitudeOf } from './instruments.ts';
import { has } from './faults.ts';

const SIGMA = 5.67e-8;
/** Convective heating constant, exaggerated so entry matters at this system's low orbital speeds. */
const HEAT = 3.6e-3;
const SKIN = 2.2e4;
const ABLATION = 5e6;

/** Drag rise around Mach 1. */
export const machDrag = (m: number): number => (m < 0.75 ? 1 : m < 1.1 ? 1 + (m - 0.75) * 3.4 : Math.max(1.05, 2.19 - (m - 1.1) * 0.42));
const machLift = (m: number): number => (m < 1 ? 1 : Math.max(0.35, Math.pow(m, -0.7)));

export interface TickResult {
  thrustDv: V3;
  accel: number;
  q: number;
  burning: boolean;
  overheated: string[];
  ripped: string[];
  /** Angle of attack from the long axis, deg. */ alpha: number;
}

/** Aerodynamic force and torque about the centre of mass, vessel frame. Drag is returned as an area so it can be integrated implicitly. */
export function aero(v: Vessel, mp: MassProps, flow: V3, speed: number, a: Air): { force: V3; torque: V3; cda: number } {
  const t = topo(v),
    q = 0.5 * a.rho * speed * speed,
    mach = speed / a.sound,
    u = scale(flow, 1 / speed);
  const cosA = u[2],
    sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA)),
    kd = machDrag(mach),
    kl = machLift(mach);
  const front = cosA >= 0 ? t.tops : t.bottoms,
    back = cosA >= 0 ? t.bottoms : t.tops;
  let axial = 0.0035 * t.wet + 0.35 * t.radialArea;
  for (const c of front) axial += c.a * (0.06 + 0.84 * c.blunt);
  for (const c of back) axial += c.a * 0.1;
  let cda = axial * Math.abs(cosA) * kd + t.side * 1.0 * sinA * sinA * sinA * Math.min(kd, 1.4);
  // Sideways force acts opposite to the cross-flow direction.
  const dir: V3 = sinA > 1e-6 ? [-u[0] / sinA, -u[1] / sinA, 0] : [0, 0, 0];
  const cross2 = 1.1 * sinA * sinA * q;
  let fn = cross2 * t.side,
    mz = cross2 * t.sideM[2];
  for (const c of front) {
    const n = 2 * c.a * (1 - c.blunt) * sinA * Math.abs(cosA) * q;
    fn += n;
    mz += n * c.z;
  }
  let force = scale(dir, fn),
    torque = cross([0, 0, fn > 0 ? mz / fn - mp.com[2] : 0], force);
  let damp = 0.25 * t.side * (t.topZ - t.bottomZ) ** 2 * 0.08;
  for (const f of t.fins) {
    const area = def(f.p).fin!.area,
      s = clamp(dot(u, f.t), -0.45, 0.45);
    const n = -q * area * FIN_SLOPE * kl * s,
      F = scale(f.t, n),
      arm = sub(f.p.pos, mp.com);
    force = add(force, F);
    torque = add(torque, cross(arm, F));
    damp += area * FIN_SLOPE * kl * arm[2] * arm[2] * 0.5;
    cda += area * (0.02 + 1.1 * s * s) * kd;
  }
  // A slender body in a sideways slide drags about its centroid.
  const k = -0.5 * a.rho * speed * damp;
  torque = add(torque, [k * v.w[0], k * v.w[1], k * 0.05 * v.w[2]]);
  for (const c of t.chutes) {
    if (c.dep !== 1 && c.dep !== 2) continue;
    const ch = def(c).chute!,
      s = c.dep === 2 ? ch.semi + (ch.full - ch.semi) * c.limit * c.limit : ch.semi * c.limit;
    cda += s;
    torque = add(torque, cross(sub(c.pos, mp.com), scale(u, -q * s * 0.2)));
    // The canopy damps swinging.
    const arm = len(sub(c.pos, mp.com)) + 1,
      d = -0.5 * a.rho * speed * s * arm * arm * 0.3;
    torque = add(torque, scale(v.w, d));
  }
  return { force, torque, cda };
}

export function tick(u: Universe, v: Vessel, dt: number): TickResult {
  const b = u.sys.bodies[v.body],
    mp = massProps(v),
    alt = len(v.r) - b.radius,
    a = air(b, alt),
    t = topo(v);
  const res: TickResult = { thrustDv: [0, 0, 0], accel: 0, q: 0, burning: false, overheated: [], ripped: [], alpha: 0 };
  const atm = a.p / 101325,
    bs = burns(v, v.throttle, atm);
  // Propulsion.
  let ft = 0;
  const live: Burn[] = [];
  for (const x of bs) {
    const en = x.d.engine!;
    let f = 1;
    if (en.ec) {
      const need = en.ec * v.throttle * dt,
        got = draw(v, 'ec', need);
      f = need > 0 ? got / need : 0;
    }
    if (f <= 0.01) continue;
    x.mdot *= f;
    const met = consume(x, dt);
    x.thrust *= f * met;
    ft += x.thrust * x.e.dir;
    u.propellant += x.mdot * dt * met;
    if (en.alt) {
      const lvl = v.throttle;
      for (const p of v.parts)
        if (p.cap.ec && p.res.ec! < p.cap.ec) {
          p.res.ec = Math.min(p.cap.ec, p.res.ec! + en.alt * lvl * dt);
          break;
        }
    }
    x.e.burn = (x.e.burn ?? 0) + dt;
    live.push(x);
  }
  const nose = qrot(v.q, [0, 0, 1]),
    thrustA = scale(nose, ft / mp.m);
  res.burning = live.length > 0;
  res.thrustDv = scale(thrustA, dt);
  // Aerodynamics.
  const wind = add(cross(spin(b), v.r), windVector(u, b, v.r, alt)),
    rel = sub(v.v, wind),
    speed = len(rel),
    inv = qconj(v.q);
  let bodyF: V3 = [0, 0, 0],
    tau: V3 = thrustTorque(live, mp.com),
    cda = 0;
  const q = 0.5 * a.rho * speed * speed;
  if (a.rho > 0 && speed > 0.1) {
    const flow = qrot(inv, rel),
      f = aero(v, mp, flow, speed, a);
    res.alpha = Math.asin(Math.min(1, Math.hypot(flow[0], flow[1]) / speed)) * 57.29578;
    bodyF = f.force;
    tau = add(tau, f.torque);
    cda = f.cda;
  }
  res.q = q;
  for (const p of v.parts)
    if (has(p, 'stuck_jet') && total(v, 'mono') > 0)
      tau = add(tau, cross(sub(p.pos, mp.com), [-60 * Math.sin(p.az), 60 * Math.cos(p.az), 0]));
  // Attitude control: rate command from the indicated pointing error, limited by available torque.
  const au = authority(v, mp, live, q, machLift(speed / a.sound));
  const lat = au.wheel + au.gimbal[0] + au.fin[0] + au.rcs[0],
    lat1 = au.wheel + au.gimbal[1] + au.fin[1] + au.rcs[1],
    roll = au.wheel + au.gimbal[2] + au.fin[2] + au.rcs[2];
  const dirI = v.dead ? null : targetDir(u, v);
  let ctl: V3 = [0, 0, 0],
    err = 0;
  if (dirI) {
    const d = qrot(qconj(attitudeOf(v)), dirI),
      s = Math.hypot(d[0], d[1]);
    err = Math.atan2(s, d[2]);
    if (lat > 0) {
      const ax: V3 = s > 1e-9 ? [-d[1] / s, d[0] / s, 0] : [1, 0, 0];
      const aMax = Math.min(lat / mp.I[0], lat1 / mp.I[1]);
      const rate = Math.min(1.5 * err, 0.75 * Math.sqrt(2 * aMax * err), 0.7),
        tc = Math.max(0.15, 3 * dt);
      const want: V3 = [ax[0] * rate, ax[1] * rate, 0],
        lim: V3 = [lat, lat1, roll];
      for (let i = 0; i < 3; i++) ctl[i] = clamp((mp.I[i] * (want[i] - v.w[i])) / tc - tau[i], -lim[i], lim[i]);
      const free = (i: number): number => au.gimbal[i] + au.fin[i];
      const extra =
        Math.max(0, Math.abs(ctl[0]) - free(0)) + Math.max(0, Math.abs(ctl[1]) - free(1)) + Math.max(0, Math.abs(ctl[2]) - free(2));
      const wheel = Math.min(extra, au.wheel * 1.5);
      if (wheel > 0) draw(v, 'ec', (wheel / 1000) * 0.04 * dt);
      if (extra > wheel && v.rcs) draw(v, 'mono', ((extra - wheel) / Math.max(0.5, t.maxR) / (240 * G0)) * dt);
    }
  }
  v.settled = !dirI || (err < 0.009 && len(v.w) < 0.02);
  // RCS translation.
  let push: V3 = [0, 0, 0];
  if (v.push && !v.dead) {
    const quads = v.parts.filter((p) => def(p).rcs),
      F = quads.length * 500,
      need = len(v.push);
    const step = Math.min(need, (F / mp.m) * dt),
      fuel = (mp.m * step) / (240 * G0);
    if (!F || total(v, 'mono') < fuel || need < 1e-4) v.push = null;
    else {
      draw(v, 'mono', fuel);
      u.propellant += fuel;
      push = scale(v.push, step / need);
      v.push = scale(v.push, 1 - step / need);
      if (need - step < 1e-4) v.push = null;
    }
  }
  // Translation: kick-drift-kick, drag implicit along the relative wind.
  const g = (r: V3): V3 => {
    const m = len(r);
    return scale(r, -b.mu / (m * m * m));
  };
  const acc = add(thrustA, scale(qrot(v.q, bodyF), 1 / mp.m));
  let v1 = madd(v.v, add(g(v.r), acc), dt / 2);
  const r1 = madd(v.r, v1, dt);
  v1 = add(madd(v1, add(g(r1), acc), dt / 2), qrot(v.q, push));
  let dragA = 0;
  if (cda > 0) {
    const w1 = sub(v1, wind),
      s1 = len(w1),
      k = (0.5 * a.rho * cda * s1) / mp.m;
    dragA = k * s1;
    v1 = add(wind, scale(w1, 1 / (1 + k * dt)));
  }
  v.r = r1;
  v.v = v1;
  // Rotation: semi-implicit Euler with gyroscopic coupling.
  const I = mp.I,
    L: V3 = [I[0] * v.w[0], I[1] * v.w[1], I[2] * v.w[2]],
    gy = cross(v.w, L);
  for (let i = 0; i < 3; i++) v.w[i] = clamp(v.w[i] + ((tau[i] + ctl[i] - gy[i]) / I[i]) * dt, -6, 6);
  const wm = len(v.w);
  if (wm > 1e-9)
    v.q = qnorm(
      qmul(
        v.q,
        (() => {
          const h = (wm * dt) / 2,
            s = Math.sin(h) / wm;
          return [v.w[0] * s, v.w[1] * s, v.w[2] * s, Math.cos(h)];
        })(),
      ),
    );
  // Loads and records.
  res.accel = (Math.abs(ft) / mp.m + dragA + len(bodyF) / mp.m) / G0;
  v.g = res.accel;
  v.stats.dv += (Math.abs(ft) / mp.m) * dt;
  v.stats.maxQ = Math.max(v.stats.maxQ, q);
  v.stats.maxG = Math.max(v.stats.maxG, res.accel);
  v.stats.maxAlt = Math.max(v.stats.maxAlt, alt);
  heat(v, a, speed, qrot(inv, rel), dt, res);
  // Burning off mixture heats the engine towards 1500 K.
  for (const x of live) if (has(x.e, 'mixture_drift')) x.e.temp += (1250 * dt) / 60;
  for (const c of t.chutes) {
    const ch = def(c).chute!;
    if (c.dep === 1 || c.dep === 2) {
      if (c.limit < 1) c.limit = Math.min(1, c.limit + dt / 5);
      if (q > ch.maxQ * (c.dep === 2 ? 0.4 : 1.3)) {
        c.dep = 3;
        v.rev++;
        res.ripped.push(c.id);
      }
    }
  }
  return res;
}

function heat(v: Vessel, a: Air, speed: number, flow: V3, dt: number, res: TickResult): void {
  const flux = a.rho > 0 ? HEAT * Math.sqrt(a.rho) * speed * speed * speed : 0;
  if (flux < 500) {
    cool(v, a.rho > 0 ? a.T : 250, dt);
    return;
  }
  const t = topo(v),
    up = flow[2] >= 0,
    front = up ? t.tops : t.bottoms,
    sin = Math.sqrt(Math.max(0, 1 - (flow[2] / speed) ** 2));
  const lead = new Map(front.map((c) => [c.p, c.a]));
  // Parts sitting behind a wide forward surface are sheltered from the side flow.
  const width = Math.max(...front.map((c) => def(c.p).d));
  for (const p of v.parts) {
    const d = def(p),
      share = lead.has(p) ? 1 : (d.d <= width ? 0.07 : 0.12) + 0.5 * sin;
    const qIn = flux * share * (lead.has(p) && !up && d.engine ? 1.1 : 1);
    let net = qIn + SIGMA * 0.8 * (a.T ** 4 - p.temp ** 4);
    if (p.res.ablator && p.temp > 1300) {
      const area = lead.get(p) ?? 0,
        take = Math.min(p.res.ablator, (Math.max(0, net) * 0.8 * area * dt) / ABLATION);
      p.res.ablator -= take;
      if (area > 0) net -= (take * ABLATION) / (area * dt);
    }
    p.temp = Math.max(100, p.temp + (net / SKIN) * dt);
    v.stats.maxTemp = Math.max(v.stats.maxTemp, p.temp);
    if (p.temp > d.maxTemp) res.overheated.push(p.id);
  }
}
export function cool(v: Vessel, ambient: number, dt: number): void {
  for (const p of v.parts) if (Math.abs(p.temp - ambient) > 1) p.temp += (ambient - p.temp) * (1 - Math.exp(-dt / 60));
}
export { norm };
