import { type V3, add, angleBetween, cross, DEG, dist, dot, len, norm, qconj, qrot, scale, sub, madd } from './vec.ts';
import { air, bodyAbs, bodyState, latLon, spin, surfaceHeight, toFixed, type Body } from './bodies.ts';
import { activeFlare, sunDir, windVector } from './environment.ts';
import { orbitInfo, type OrbitInfo } from './orbit.ts';
import { G0 } from './parts.ts';
import type { Universe, Vessel } from './types.ts';
import { burns, capacity, def, massProps, natural, netThrust, topo, total } from './vessel.ts';
import { actual, shown, thrustRead } from './instruments.ts';

export const bodyOf = (u: Universe, v: Vessel): Body => u.sys.bodies[v.body];
export const altitude = (u: Universe, v: Vessel): number => len(v.r) - bodyOf(u, v).radius;
export const airspeed = (u: Universe, v: Vessel): V3 => sub(v.v, cross(spin(bodyOf(u, v)), v.r));
/** Velocity relative to the moving air. */
export const airflow = (u: Universe, v: Vessel): V3 => sub(airspeed(u, v), windVector(u, bodyOf(u, v), v.r, altitude(u, v)));
export const orbitOf = (u: Universe, v: Vessel): OrbitInfo => orbitInfo(bodyOf(u, v).mu, v.r, v.v, u.ut);
export const noseOf = (v: Vessel): V3 => qrot(v.q, [0, 0, 1]);

/** Height of the vessel's lowest point above the surface. */
export function agl(u: Universe, v: Vessel): number {
  const b = bodyOf(u, v),
    t = topo(v),
    alt = len(v.r) - b.radius;
  if (v.ground) return 0;
  const com = massProps(v).com[2],
    up = dot(noseOf(v), norm(v.r));
  const low = Math.max(up > 0 ? (com - t.bottomZ) * up : (t.topZ - com) * -up, t.maxR * Math.sqrt(Math.max(0, 1 - up * up)));
  return alt - surfaceHeight(b, norm(toFixed(b, v.r, u.ut))) - low;
}

export interface Axes {
  up: V3;
  east: V3;
  north: V3;
}
export function axes(r: V3): Axes {
  const up = norm(r);
  let east: V3 = [-up[1], up[0], 0];
  east = len(east) < 1e-9 ? [0, 1, 0] : norm(east);
  return { up, east, north: cross(up, east) };
}
export const fromPitchHeading = (r: V3, pitch: number, heading: number): V3 => {
  const a = axes(r),
    p = pitch * DEG,
    h = heading * DEG;
  return add(scale(a.up, Math.sin(p)), scale(add(scale(a.north, Math.cos(h)), scale(a.east, Math.sin(h))), Math.cos(p)));
};
export const pitchHeading = (r: V3, d: V3): { pitch: number; heading: number } => {
  const a = axes(r);
  return { pitch: 90 - angleBetween(a.up, d) / DEG, heading: (((Math.atan2(dot(d, a.east), dot(d, a.north)) / DEG) % 360) + 360) % 360 };
};

/** Position and velocity of the target relative to the vessel, inertial axes. */
export function relTarget(u: Universe, v: Vessel): { r: V3; v: V3 } | null {
  if (!v.target) return null;
  const mine = (): { r: V3; v: V3 } => {
    const b = bodyAbs(u.sys, v.body, u.ut);
    return { r: add(b.r, v.r), v: add(b.v, v.v) };
  };
  if (v.target.kind === 'body') {
    const tb = u.sys.bodies[v.target.id];
    if (tb.parent === v.body) {
      const s = bodyState(u.sys, tb.id, u.ut);
      return { r: sub(s.r, v.r), v: sub(s.v, v.v) };
    }
    const s = bodyAbs(u.sys, tb.id, u.ut),
      m = mine();
    return { r: sub(s.r, m.r), v: sub(s.v, m.v) };
  }
  const o = u.vessels.find((x) => x.id === v.target!.id);
  if (!o) return null;
  if (o.body === v.body) return { r: sub(o.r, v.r), v: sub(o.v, v.v) };
  const s = bodyAbs(u.sys, o.body, u.ut),
    m = mine();
  return { r: sub(add(s.r, o.r), m.r), v: sub(add(s.v, o.v), m.v) };
}

/** Free ports with outward axis and face position, inertial, relative to the vessel's body. */
export function portPose(v: Vessel, id: string): { r: V3; axis: V3 } | null {
  const p = topo(v).byId.get(id);
  if (!p || !def(p).port) return null;
  const out = portSide(v, id),
    com = massProps(v).com,
    face: V3 = [p.pos[0], p.pos[1], p.pos[2] + (out * def(p).h) / 2];
  return { r: add(v.r, qrot(v.q, sub(face, com))), axis: qrot(v.q, [0, 0, out]) };
}
/** Which way a port faces along vessel Z: away from the part it is attached to. */
export function portSide(v: Vessel, id: string): 1 | -1 {
  const t = topo(v),
    p = t.byId.get(id)!,
    n = (p.parent && t.byId.get(p.parent)) || t.kids.get(id)!.find((k) => k.at !== 'side');
  return n && n.pos[2] > p.pos[2] ? -1 : 1;
}

/**
 * Height above ground at which full-thrust braking against the surface velocity would stop the vessel,
 * starting now. Negative means it is too late. Point-mass estimate ignoring air.
 */
export function stopAgl(u: Universe, real: Vessel): number {
  const v = shown(real),
    b = bodyOf(u, v),
    bs = burns(v, 1, air(b, altitude(u, v)).p / 101325);
  const T = netThrust(bs),
    md = bs.reduce((s, x) => s + x.mdot, 0);
  if (T <= 0) return -1e9;
  let m = massProps(v).m,
    r = v.r,
    vel = airspeed(u, v),
    t = 0;
  const T0 = Math.max(0.05, (len(vel) * m) / T / 60);
  for (let i = 0; i < 400; i++) {
    const s = len(vel),
      a = T / m;
    if (s < a * 0.05) break;
    const h = Math.min(T0, Math.max(0.02, (s / a) * 0.5)),
      rm = len(r);
    const g = scale(r, -b.mu / (rm * rm * rm)),
      next = madd(madd(vel, vel, (-a * h) / s), g, h);
    // Below this thrust level braking never ends: report failure rather than loop.
    if (len(next) > s * 1.5 + 100) return -1e9;
    r = madd(r, scale(add(vel, next), 0.5), h);
    vel = next;
    m = Math.max(m * 0.05, m - md * h);
    t += h;
  }
  const com = massProps(v).com[2] - topo(v).bottomZ;
  return len(r) - b.radius - surfaceHeight(b, norm(toFixed(b, r, u.ut))) - com;
}

const maxThrust = (u: Universe, v: Vessel): number => netThrust(burns(v, 1, air(bodyOf(u, v), altitude(u, v)).p / 101325));
const grav = (u: Universe, v: Vessel): number => bodyOf(u, v).mu / dot(v.r, v.r);
const rel = (u: Universe, v: Vessel): { r: V3; v: V3 } => relTarget(u, v) ?? { r: [NaN, 0, 0], v: [NaN, 0, 0] };
/** Offset of the target port from this vessel's free port, and velocity relative to the target, in vessel axes [right, up, forward]. */
export function portFrame(u: Universe, v: Vessel): { off: V3; vel: V3 } | null {
  const o = v.target?.kind === 'vessel' ? u.vessels.find((x) => x.id === v.target!.id) : null,
    theirs = o && v.target!.port ? portPose(o, v.target!.port) : null,
    mine = v.parts.find((p) => def(p).port && !p.dock);
  if (!o || o.body !== v.body) return null;
  const inv = qconj(v.q);
  // Without a pair of ports the figures refer to the centres of the two vessels.
  return { off: qrot(inv, theirs && mine ? sub(theirs.r, portPose(v, mine.id)!.r) : sub(o.r, v.r)), vel: qrot(inv, sub(v.v, o.v)) };
}
type Var = [describe: string, f: (u: Universe, v: Vessel) => number];

/** Each is computed from the vessel as its instruments show it. */
const READINGS: Record<string, Var> = {
  __proto__: null as never,
  ut: ['universal time, s', (u) => u.ut],
  met: ['time since launch, s', (u, v) => (v.launched === null ? 0 : u.ut - v.launched)],
  altitude: ['height above datum, m', altitude],
  agl: ['height of lowest point above ground or water, m', agl],
  apoapsis: [
    'apoapsis altitude, m (1e30 on escape)',
    (u, v) => {
      const a = orbitOf(u, v).ap;
      return Number.isFinite(a) ? a - bodyOf(u, v).radius : 1e30;
    },
  ],
  periapsis: ['periapsis altitude, m', (u, v) => orbitOf(u, v).pe - bodyOf(u, v).radius],
  eta_apoapsis: ['seconds to apoapsis', (u, v) => orbitOf(u, v).tAp],
  eta_periapsis: ['seconds to periapsis; negative once past it on escape', (u, v) => orbitOf(u, v).tPe],
  period: ['orbital period, s', (u, v) => orbitOf(u, v).period],
  eccentricity: ['orbit eccentricity', (u, v) => orbitOf(u, v).ecc],
  inclination: ['orbit inclination, deg', (u, v) => orbitOf(u, v).inc / DEG],
  orbital_speed: ['inertial speed, m/s', (_, v) => len(v.v)],
  surface_speed: ['speed relative to rotating surface, m/s', (u, v) => len(airspeed(u, v))],
  course: ['compass direction of motion over the ground, degrees', (u, v) => pitchHeading(v.r, norm(airspeed(u, v))).heading],
  vertical_speed: ['climb rate, m/s', (_, v) => dot(v.v, norm(v.r))],
  horizontal_speed: [
    'surface-relative horizontal speed, m/s',
    (u, v) => {
      const s = airspeed(u, v),
        k = dot(s, norm(v.r));
      return Math.sqrt(Math.max(0, dot(s, s) - k * k));
    },
  ],
  flight_path_angle: ['angle of surface velocity above horizon, deg', (u, v) => 90 - angleBetween(norm(v.r), airspeed(u, v)) / DEG],
  pitch: ['nose above horizon, deg', (_, v) => pitchHeading(v.r, noseOf(v)).pitch],
  heading: ['nose compass heading, deg', (_, v) => pitchHeading(v.r, noseOf(v)).heading],
  latitude: ['deg', (u, v) => latLon(bodyOf(u, v), v.r, u.ut).lat],
  longitude: ['deg', (u, v) => latLon(bodyOf(u, v), v.r, u.ut).lon],
  q: [
    'dynamic pressure, Pa',
    (u, v) => {
      const s = airflow(u, v);
      return 0.5 * air(bodyOf(u, v), altitude(u, v)).rho * dot(s, s);
    },
  ],
  mach: [
    'Mach number (0 in vacuum)',
    (u, v) => {
      const a = air(bodyOf(u, v), altitude(u, v));
      return a.rho > 0 ? len(airflow(u, v)) / a.sound : 0;
    },
  ],
  angle_of_attack: [
    'deg between the long axis and the airflow; 0 in vacuum',
    (u, v) => {
      const s = airflow(u, v),
        a = angleBetween(noseOf(v), s) / DEG;
      return air(bodyOf(u, v), altitude(u, v)).rho > 0 && len(s) > 5 ? Math.min(a, 180 - a) : 0;
    },
  ],
  g_force: ['load felt now, g; 0 while coasting', (_, v) => v.g ?? 0],
  supplies: ['kg aboard', (_, v) => total(v, 'supplies')],
  faults: ['number of parts with a known fault', (_, v) => v.parts.filter((p) => p.fault && (p.fault !== 'leak' || p.told)).length],
  turn_rate: ['deg/s', (_, v) => len(v.w) / DEG],
  sun_angle: ['deg between nose and star, from an optical sensor', (u, v) => angleBetween(noseOf(actual(v)), sunDir(u, v)) / DEG],
  crew_dose: [
    'highest radiation dose aboard; 4 ill, 8 fatal',
    (u, v) => Math.max(0, ...v.parts.flatMap((p) => p.crew.map((c) => u.crew[c]?.dose ?? 0))),
  ],
  flare: ['strength of the solar flare in progress, 0 to 4', (u) => activeFlare(u)?.level ?? 0],
  pressure: ['air pressure, Pa', (u, v) => air(bodyOf(u, v), altitude(u, v)).p],
  mass: ['kg', (_, v) => (natural(v) ? NaN : massProps(v).m)],
  // Wrapped, because modules may load in either order.
  thrust: ['current thrust, N', (u, v) => thrustRead(u, v)],
  max_thrust: ['thrust at full throttle now, N', maxThrust],
  twr: ['full-throttle thrust to local weight', (u, v) => maxThrust(u, v) / (massProps(v).m * grav(u, v))],
  gravity: ['local gravity, m/s2', grav],
  throttle: ['0 to 1', (_, v) => v.throttle],
  stage: ['number of stages fired', (_, v) => v.stageNo],
  stages_left: ['stages not yet fired', (_, v) => v.stages.length],
  flameout: [
    '1 if any ignited engine has no propellant',
    (_, w) => {
      // Chamber pressure is gone, whatever the gauges say.
      const v = actual(w),
        l = topo(v).engines.filter((e) => e.on),
        b = burns(v, 1, 0);
      return l.some((e) => !b.some((x) => x.e === e)) ? 1 : 0;
    },
  ],
  methalox: ['kg aboard', (_, v) => total(v, 'methalox')],
  mono: ['kg aboard', (_, v) => total(v, 'mono')],
  charge: ['electric charge, fraction 0-1', (_, v) => total(v, 'ec') / (capacity(v, 'ec') || 1)],
  ablator: ['kg aboard', (_, v) => total(v, 'ablator')],
  temperature: ['hottest part as fraction of its limit', (_, v) => Math.max(...v.parts.map((p) => p.temp / def(p).maxTemp))],
  stop_agl: [
    'height above ground where a full-thrust retrograde burn started now would stop, m; start braking as it nears a safe margin',
    stopAgl,
  ],
  landed: ['1 when resting on the surface', (_, v) => (v.ground ? 1 : 0)],
  link: ['1 when in contact with mission control', (_, v) => (v.link.ok ? 1 : 0)],
  target_distance: ['m to target', (u, v) => len(rel(u, v).r)],
  target_speed: ['speed relative to target, m/s', (u, v) => len(rel(u, v).v)],
  target_closing: [
    'closing rate, m/s; positive when approaching',
    (u, v) => {
      const t = rel(u, v);
      return -dot(t.v, norm(t.r));
    },
  ],
  port_forward: [
    'target port (or centre, without ports) relative to mine along my nose, m; positive is ahead',
    (u, v) => portFrame(u, v)?.off[2] ?? NaN,
  ],
  port_right: ['target port to my right, m', (u, v) => portFrame(u, v)?.off[0] ?? NaN],
  port_up: ['target port above me, m', (u, v) => portFrame(u, v)?.off[1] ?? NaN],
  rel_forward: ['my velocity relative to the target along my nose, m/s', (u, v) => portFrame(u, v)?.vel[2] ?? NaN],
  rel_right: ['same, to my right, m/s', (u, v) => portFrame(u, v)?.vel[0] ?? NaN],
  rel_up: ['same, upwards, m/s', (u, v) => portFrame(u, v)?.vel[1] ?? NaN],
  phase_time: ['seconds since the current program phase began', (u, v) => (v.prog && v.prog.tPhase >= 0 ? u.ut - v.prog.tPhase : 0)],
  node_eta: ['seconds to next node', (u, v) => (v.nodes.length ? v.nodes[0].ut - u.ut : NaN)],
  pointing_error: [
    'deg between nose and commanded direction',
    (u, v) => {
      const d = targetDir(u, v);
      return d ? angleBetween(noseOf(v), d) / DEG : 0;
    },
  ],
};

/** Variables available to flight programs and advance conditions, as the instruments give them. */
export const VARS: Record<string, Var> = Object.assign(
  Object.create(null),
  Object.fromEntries(Object.entries(READINGS).map(([k, [d, f]]) => [k, [d, (u: Universe, v: Vessel) => f(u, shown(v))]])),
);

export const MODES = [
  'sun',
  'anti_sun',
  'prograde',
  'retrograde',
  'normal',
  'antinormal',
  'radial_out',
  'radial_in',
  'surface_prograde',
  'surface_retrograde',
  'up',
  'node',
  'target',
  'anti_target',
  'target_prograde',
  'target_retrograde',
  'dock',
  'pitch_heading',
  'hold',
  'free',
] as const;

/** Prograde, normal and radial-out unit vectors for a state. */
export function orbitFrame(r: V3, v: V3): { P: V3; N: V3; R: V3 } {
  const P = norm(v),
    N = norm(cross(r, v));
  return { P, N, R: cross(P, N) };
}

/** Commanded nose direction in inertial axes, or null when attitude is free. */
export function targetDir(u: Universe, v: Vessel): V3 | null {
  const a = v.att;
  if (!a) return null;
  switch (a.mode) {
    case 'prograde':
      return norm(v.v);
    case 'retrograde':
      return scale(norm(v.v), -1);
    case 'normal':
      return orbitFrame(v.r, v.v).N;
    case 'antinormal':
      return scale(orbitFrame(v.r, v.v).N, -1);
    case 'radial_out':
      return orbitFrame(v.r, v.v).R;
    case 'radial_in':
      return scale(orbitFrame(v.r, v.v).R, -1);
    case 'surface_prograde': {
      const s = airspeed(u, v);
      return len(s) < 1 ? norm(v.r) : norm(s);
    }
    case 'surface_retrograde': {
      const s = airspeed(u, v);
      return len(s) < 1 ? norm(v.r) : scale(norm(s), -1);
    }
    case 'up':
      return norm(v.r);
    case 'sun':
      return sunDir(u, v);
    case 'anti_sun':
      return scale(sunDir(u, v), -1);
    case 'pitch_heading':
      return fromPitchHeading(v.r, a.pitch ?? 90, a.heading ?? 90);
    case 'hold':
    case 'node':
      return a.vec ?? null;
    case 'dock': {
      const o = v.target?.kind === 'vessel' ? u.vessels.find((x) => x.id === v.target!.id) : null;
      const pose = o && v.target!.port ? portPose(o, v.target!.port) : null;
      const mine = v.parts.find((p) => def(p).port && !p.dock);
      return pose && mine ? scale(pose.axis, -portSide(v, mine.id)) : null;
    }
    default: {
      const t = relTarget(u, v);
      if (!t) return null;
      if (a.mode === 'target') return norm(t.r);
      if (a.mode === 'anti_target') return scale(norm(t.r), -1);
      if (len(t.v) < 0.02) return a.vec ?? noseOf(v);
      return a.mode === 'target_prograde' ? scale(norm(t.v), -1) : norm(t.v);
    }
  }
}
export { dist, G0 };
