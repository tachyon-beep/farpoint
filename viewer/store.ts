import { type V3, type Quat, add, clamp, dot, len, madd, norm, qaxis, qmul, qnorm, scale, sub } from '../src/core/vec.ts';
import { type Body, type System, bodyAbs, rotAngle, toFixed, toInertial } from '../src/core/bodies.ts';
import { kepler, lambert, orbitInfo, type Conic } from '../src/core/orbit.ts';
import type { Frame } from '../src/core/sim.ts';
import type { StateView, TruthView, VesselView } from '../src/server/contract.ts';
import { getFrames, getState, getSystem, Refused } from './api.ts';

export interface Pose {
  id: string;
  body: string;
  r: V3;
  v: V3;
  q: Quat;
  th: number;
  ground: boolean;
}
/** `seen` is when the server reported the figures; `ut` is when this shape began, which reconstruction may place later. */
interface Snap {
  ut: number;
  seen: number;
  view: VesselView;
  /** The true state behind the same report; only for a referee. */ truth?: TruthView;
}
type FrameVessel = Frame['v'][number];
/** How to move between two frames. `ea`, `eb` are the conic's misses at the ends, blended out along the way. */
type Segment =
  | { kind: 'ground'; a: V3; b: V3; qa: Quat; qb: Quat }
  | { kind: 'line'; b: V3 }
  | { kind: 'arc'; b: V3 }
  | { kind: 'conic'; c: Conic; ea: V3; eb: V3 };

const MAX_FRAMES = 40000,
  MAX_SNAPS = 1500;
/** Playback time given to an interval: real for dense frames, compressed for long coasts. */
const weigh = (dt: number): number => (dt <= 2 ? dt : 2 * (1 + Math.log(dt / 2)));
const slerp = (a: Quat, b: Quat, s: number): Quat => {
  let d = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const f = d < 0 ? -1 : 1;
  d *= f;
  if (d > 0.9995)
    return qnorm([a[0] + (b[0] * f - a[0]) * s, a[1] + (b[1] * f - a[1]) * s, a[2] + (b[2] * f - a[2]) * s, a[3] + (b[3] * f - a[3]) * s]);
  const w = Math.acos(d),
    k = Math.sin(w),
    x = Math.sin((1 - s) * w) / k,
    y = (Math.sin(s * w) / k) * f;
  return [a[0] * x + b[0] * y, a[1] * x + b[1] * y, a[2] * x + b[2] * y, a[3] * x + b[3] * y];
};
const mix = (a: V3, b: V3, s: number): V3 => madd(a, sub(b, a), s);
const spinQ = (q: Quat, angle: number): Quat => qmul(qaxis([0, 0, 1], angle), q);
/** Appends the part of `tail` that follows the last item already in `all`. */
function extend<T>(all: T[], tail: T[]): void {
  const last = all.length ? JSON.stringify(all[all.length - 1]) : null,
    i = last ? tail.findLastIndex((x) => JSON.stringify(x) === last) : -1;
  all.push(...tail.slice(i + 1));
}
const partKey = (v: VesselView): string => v.rev + '|' + v.parts.map((p) => (p.on ? 1 : 0) + p.dep * 2).join('');

export class Store {
  sys: System | null = null;
  state: StateView | null = null;
  online = false;
  /** Why the server refuses this viewer, if it does. */ refused: string | null = null;
  /** False while a new session is loading and the views still hold the old system. */
  ready = false;
  frames: Frame[] = [];
  base = 0;
  /** Cumulative playback weight, parallel to `frames`. */
  weight: number[] = [];
  /** The server sends only the newest events and messages; these keep everything seen this session. */
  events: StateView['events'] = [];
  messages: StateView['messages'] = [];
  onSession: () => void = () => {};
  private snaps = new Map<string, Snap[]>();
  private conics = new Map<string, Conic[]>();
  private segs = new Map<string, Segment>();
  private segFrame = -1;
  private busy = false;
  private again = false;

  /** Fetches state and any new frames. Overlapping calls are merged into one follow-up. */
  async poll(): Promise<void> {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    try {
      do {
        this.again = false;
        const st = await getState();
        if (!this.sys || st.session !== this.state?.session) {
          this.ready = false;
          const sv = await getSystem(),
            bodies: Record<string, Body> = {};
          for (const [id, b] of Object.entries(sv.bodies)) bodies[id] = { ...b, soi: b.soi ?? Infinity };
          this.sys = { seed: 0, bodies, order: sv.order, children: {}, home: sv.home, star: sv.star };
          this.reset();
          this.ingest(st);
          await this.pullFrames(st.frameEnd);
          this.onSession();
          this.ready = true;
        } else {
          this.ingest(st);
          await this.pullFrames(st.frameEnd);
        }
        this.online = true;
        this.refused = null;
      } while (this.again);
    } catch (e) {
      this.online = false;
      this.refused = e instanceof Refused ? e.message : null;
    } finally {
      this.busy = false;
    }
  }

  private reset(): void {
    this.frames = [];
    this.weight = [];
    this.base = 0;
    this.events = [];
    this.messages = [];
    this.snaps.clear();
    this.conics.clear();
    this.segs.clear();
    this.segFrame = -1;
  }

  /** States of a recording in order, so that the panels can follow playback. */
  private steps: StateView[] | null = null;
  keepSteps(): void {
    this.steps = [];
  }
  private shown = Infinity;
  /** What had happened by the time shown. */
  past<T extends { ut: number }>(l: T[]): T[] {
    return this.shown === Infinity ? l : l.filter((x) => x.ut <= this.shown + 1e-6);
  }
  /** Lets the panels show the state as it was at time t. */
  showAt(t: number): void {
    this.shown = t;
    const l = this.steps;
    if (!l?.length) return;
    let i = l.length - 1;
    while (i > 0 && l[i].ut > t + 1e-6) i--;
    this.state = l[i];
  }

  private ingest(st: StateView): void {
    this.state = st;
    this.steps?.push(st);
    extend(this.events, st.events);
    extend(this.messages, st.messages);
    for (const v of st.vessels) {
      let l = this.snaps.get(v.id);
      if (!l) this.snaps.set(v.id, (l = []));
      const last = l[l.length - 1],
        truth = st.referee?.find((x) => x.vessel === v.id);
      if (last && last.ut === st.ut) Object.assign(last, { view: v, truth });
      else {
        if (last && partKey(last.view) !== partKey(v)) this.split(l, last, v, st.ut);
        l.push({ ut: st.ut, seen: st.ut, view: v, truth });
      }
      if (l.length > MAX_SNAPS) l.splice(1, MAX_SNAPS / 3);
      if (!v.ground) {
        this.learn(v.id, { body: v.body, t: st.ut, r: v.r, v: v.v });
        for (const p of v.patches) this.learn(v.id, { body: p.body, t: p.t, r: p.r, v: p.v });
      }
    }
  }
  private learn(id: string, c: Conic): void {
    let l = this.conics.get(id);
    if (!l) this.conics.set(id, (l = []));
    const mu = this.sys!.bodies[c.body].mu;
    for (const x of l) {
      if (x.body !== c.body) continue;
      const s = kepler(mu, x.r, x.v, c.t - x.t);
      if (len(sub(s.r, c.r)) < 1e-6 * len(c.r) && len(sub(s.v, c.v)) < 1e-6 * len(c.v)) return;
    }
    l.push(c);
    if (l.length > 48) l.shift();
  }

  /**
   * Between two polls a vessel may have fired several stages. Their events carry the times, and the
   * stage lists say what each one did, so intermediate shapes are reconstructed for playback.
   */
  private split(l: Snap[], from: Snap, to: VesselView, until: number): void {
    const left = new Set(to.parts.map((p) => p.id));
    let cur = from.view,
      hit = 0;
    const push = (ut: number): void => {
      l.push({ ut, seen: from.seen, view: cur, truth: from.truth });
      hit = ut;
    };
    for (const e of this.events) {
      if (e.vessel !== to.id || (e.ut <= from.ut && e.type !== 'staging') || e.ut < from.ut || e.ut > until) continue;
      if (e.type === 'staging' && cur.stages.length > to.stages.length) {
        const ids = new Set(cur.stages[0]),
          decs = cur.parts.filter((p) => ids.has(p.id) && p.cat !== 'engine' && p.cat !== 'booster' && !left.has(p.id));
        const parts = cur.parts
          .filter(
            (p) =>
              left.has(p.id) ||
              !decs.some(
                (d) =>
                  d === p ||
                  (d.radial
                    ? Math.hypot(p.pos[0], p.pos[1]) >= Math.hypot(d.pos[0], d.pos[1]) - 0.01 &&
                      Math.abs(Math.atan2(Math.sin(p.az - d.az), Math.cos(p.az - d.az))) < 0.4
                    : d.cat !== 'aero' && p.pos[2] <= d.pos[2] + 0.01),
              ),
          )
          .map((p) => (ids.has(p.id) && (p.cat === 'engine' || p.cat === 'booster') ? { ...p, on: true } : p));
        let m = 0,
          z = 0;
        for (const p of parts) {
          const k = p.d * p.d * p.h;
          m += k;
          z += k * p.pos[2];
        }
        const com: V3 = parts.length === cur.parts.length ? cur.com : parts.length === to.parts.length ? to.com : [0, 0, m ? z / m : 0];
        cur = { ...cur, parts, com, stages: cur.stages.slice(1), rev: cur.rev + 0.01, telemetry: { ...cur.telemetry, max_thrust: null } };
        push(e.ut);
      } else if (e.type === 'parachute') {
        const [id] = e.msg.split(' '),
          dep = e.msg.includes('fully') ? 2 : 1;
        cur = { ...cur, parts: cur.parts.map((p) => (p.id === id ? { ...p, dep } : p)), rev: cur.rev + 0.01 };
        push(e.ut);
      } else if (/destroyed|parachute_lost|dock|separated|landed|splash/.test(e.type) && e.ut > hit) {
        l.push({
          ut: e.ut,
          seen: from.seen,
          view: { ...to, telemetry: cur.telemetry, resources: cur.resources, situation: cur.situation, throttle: cur.throttle },
          truth: from.truth,
        });
        return;
      }
    }
  }

  private async pullFrames(end: number): Promise<void> {
    if (end < this.base + this.frames.length) {
      this.frames = [];
      this.weight = [];
      this.base = 0;
      this.segFrame = -1;
    }
    let next = this.base + this.frames.length;
    while (next < end) {
      const f = await getFrames(next);
      if (!f.frames.length) break;
      if (f.first !== next) {
        this.frames = [];
        this.weight = [];
        this.base = f.first;
        this.segFrame = -1;
      }
      for (const x of f.frames) {
        const prev = this.frames[this.frames.length - 1];
        this.weight.push(prev ? this.weight[this.weight.length - 1] + weigh(Math.max(0, x.ut - prev.ut)) : 0);
        this.frames.push(x);
      }
      next = f.next;
    }
    if (this.frames.length > MAX_FRAMES) {
      const n = this.frames.length - MAX_FRAMES * 0.8;
      this.frames.splice(0, n);
      this.weight.splice(0, n);
      this.base += n;
      this.segFrame = -1;
    }
  }

  /** Newest time that can be shown. */
  get end(): number {
    return this.frames.length ? this.frames[this.frames.length - 1].ut : (this.state?.ut ?? 0);
  }
  get start(): number {
    return this.frames.length ? this.frames[0].ut : (this.state?.ut ?? 0);
  }
  /** Index of the last frame at or before t. */
  private index(t: number): number {
    let lo = 0,
      hi = this.frames.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.frames[m].ut <= t) lo = m + 1;
      else hi = m;
    }
    return Math.max(0, lo - 1);
  }
  toWeight(t: number): number {
    if (!this.frames.length) return 0;
    const i = this.index(t),
      f = this.frames,
      n = f[i + 1];
    return n ? this.weight[i] + (this.weight[i + 1] - this.weight[i]) * clamp((t - f[i].ut) / (n.ut - f[i].ut), 0, 1) : this.weight[i];
  }
  fromWeight(w: number): number {
    const W = this.weight,
      f = this.frames;
    if (!f.length) return this.end;
    let lo = 0,
      hi = W.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (W[m] <= w) lo = m + 1;
      else hi = m;
    }
    const i = Math.max(0, lo - 1);
    return i + 1 < f.length ? f[i].ut + (f[i + 1].ut - f[i].ut) * clamp((w - W[i]) / (W[i + 1] - W[i]), 0, 1) : f[i].ut;
  }
  get weightStart(): number {
    return this.weight[0] ?? 0;
  }
  get weightEnd(): number {
    return this.weight[this.weight.length - 1] ?? 0;
  }

  /** Description of a vessel as last known at time t. */
  viewAt(id: string, t: number): (Snap & { next?: VesselView }) | null {
    const l = this.snaps.get(id);
    if (!l) return null;
    let lo = 0,
      hi = l.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (l[m].ut <= t + 1e-6) lo = m + 1;
      else hi = m;
    }
    const k = Math.max(0, lo - 1);
    return { ...l[k], next: l[k + 1]?.view };
  }
  get(id: string | null): VesselView | undefined {
    return id ? this.state?.vessels.find((v) => v.id === id) : undefined;
  }

  posesAt(t: number): Pose[] {
    if (!this.sys || !this.state) return [];
    if (!this.frames.length) return this.state.vessels.map((v) => this.poseOfView(v, t));
    const i = this.index(t),
      a = this.frames[i],
      b = this.frames[i + 1];
    if (i + this.base !== this.segFrame) {
      this.segs.clear();
      this.segFrame = i + this.base;
    }
    const out = a.v.map((x) => this.between(x, a, b, i, t));
    // Commands given since the last frame already show at the newest moment.
    if (t >= this.end) for (const p of out) p.th = this.get(p.id)?.throttle ?? p.th;
    // Vessels placed by a mission before any time has passed have no frame yet.
    if (t >= this.end) for (const v of this.state.vessels) if (!a.v.some((x) => x.id === v.id)) out.push(this.poseOfView(v, t));
    return out;
  }
  private poseOfView(v: VesselView, t: number): Pose {
    const b = this.sys!.bodies[v.body],
      dt = t - this.state!.ut,
      s = v.ground || !dt ? { r: v.r, v: v.v } : kepler(b.mu, v.r, v.v, dt);
    return { id: v.id, body: v.body, r: s.r, v: s.v, q: v.q, th: v.throttle, ground: v.ground };
  }

  private between(x: FrameVessel, a: Frame, b: Frame | undefined, i: number, t: number): Pose {
    const sys = this.sys!,
      body = sys.bodies[x.b],
      q = x.q as Quat,
      y = b?.v.find((k) => k.id === x.id);
    const pose = (r: V3, v: V3, qq: Quat): Pose => ({ id: x.id, body: x.b, r, v, q: qq, th: x.th, ground: x.g === 1 });
    const spinV = (r: V3): V3 => {
      const w = (2 * Math.PI) / body.rotPeriod;
      return [-r[1] * w, r[0] * w, 0];
    };
    if (!b || !y) {
      if (x.g) {
        const dt = rotAngle(body, t) - rotAngle(body, a.ut),
          r = toInertial(body, toFixed(body, x.p, a.ut), t);
        return pose(r, spinV(r), spinQ(q, dt));
      }
      const l = this.conics
        .get(x.id)
        ?.findLast((c) => c.body === x.b && len(sub(kepler(body.mu, c.r, c.v, a.ut - c.t).r, x.p)) < 1e-4 * len(x.p));
      if (l) {
        const s = kepler(body.mu, l.r, l.v, t - l.t);
        return pose(t === a.ut ? x.p : s.r, s.v, q);
      }
      return pose(x.p, this.slope(x, i, a) ?? [0, 0, 0], q);
    }
    let seg = this.segs.get(x.id);
    if (!seg) {
      seg = this.plan(x, y, a, b, i);
      this.segs.set(x.id, seg);
    }
    const dt = b.ut - a.ut,
      s = clamp((t - a.ut) / dt, 0, 1);
    if (seg.kind === 'ground') {
      const w = rotAngle(body, t),
        m = mix(seg.a, seg.b, s),
        r = toInertial(body, scale(norm(m), len(seg.a) + (len(seg.b) - len(seg.a)) * s), t);
      return pose(r, spinV(r), spinQ(slerp(seg.qa, seg.qb, s), w));
    }
    const qq = slerp(q, y.q as Quat, s);
    if (seg.kind === 'conic') {
      const k = kepler(body.mu, seg.c.r, seg.c.v, t - seg.c.t);
      return pose(add(k.r, mix(seg.ea, seg.eb, s)), k.v, qq);
    }
    const chord = scale(sub(seg.b, x.p), 1 / dt);
    if (seg.kind === 'arc') {
      const m = mix(norm(x.p), norm(seg.b), s);
      return pose(scale(norm(m), len(x.p) + (len(seg.b) - len(x.p)) * s), chord, qq);
    }
    // Constant gravity along the chord: exact enough at frame spacing and gives a usable velocity.
    const rm = len(x.p),
      g = scale(x.p, -body.mu / rm ** 3),
      tau = t - a.ut;
    return pose(madd(madd(x.p, chord, tau), g, 0.5 * tau * (tau - dt)), madd(chord, g, tau - dt / 2), qq);
  }

  /** Velocity at frame i from its neighbours on the same body, or null when they are too far apart. */
  private slope(x: FrameVessel, i: number, a: Frame): V3 | null {
    const body = this.sys!.bodies[x.b];
    for (const j of [i - 1, i + 1]) {
      const f = this.frames[j],
        dt = f ? f.ut - a.ut : 0,
        y = dt && Math.abs(dt) <= 2 ? f.v.find((k) => k.id === x.id && k.b === x.b && k.g === x.g) : undefined;
      if (y) return madd(scale(sub(y.p, x.p), 1 / dt), x.p, (body.mu / len(x.p) ** 3) * (dt / 2));
    }
    return null;
  }

  private plan(x: FrameVessel, y: FrameVessel, a: Frame, b: Frame, i: number): Segment {
    const sys = this.sys!,
      body = sys.bodies[x.b],
      dt = b.ut - a.ut;
    if (x.g && y.g && x.b === y.b)
      return {
        kind: 'ground',
        a: toFixed(body, x.p, a.ut),
        b: toFixed(body, y.p, b.ut),
        qa: spinQ(x.q as Quat, -rotAngle(body, a.ut)),
        qb: spinQ(y.q as Quat, -rotAngle(body, b.ut)),
      };
    const pb: V3 = x.b === y.b ? y.p : sub(add(bodyAbs(sys, y.b, b.ut).r, y.p), bodyAbs(sys, x.b, b.ut).r);
    if (dt <= 2) return { kind: 'line', b: pb };
    let best: Segment | null = null,
      err = 0.02 * (len(x.p) + len(pb));
    const offer = (c: Conic, limit: number): void => {
      const ea = sub(x.p, kepler(body.mu, c.r, c.v, a.ut - c.t).r),
        eb = sub(pb, kepler(body.mu, c.r, c.v, b.ut - c.t).r),
        e = len(ea) + len(eb);
      if (e < Math.min(limit, best ? err : limit)) {
        best = { kind: 'conic', c, ea, eb };
        err = e;
      }
    };
    for (const c of this.conics.get(x.id) ?? []) if (c.body === x.b) offer(c, err);
    if (best) return best;
    const v = this.slope(x, i, a);
    if (v) {
      offer({ body: x.b, t: a.ut, r: x.p, v }, 0.15 * len(x.p));
      if (best) return best;
    }
    const guess = v && dot(v, v) > 0 ? orbitInfo(body.mu, x.p, v) : null;
    if (!guess || dt < guess.period) {
      const l = lambert(body.mu, x.p, pb, dt, guess && len(guess.h) > 0 ? guess.h : [0, 0, 1]);
      // Reject solutions that would dive through the body.
      if (l && orbitInfo(body.mu, x.p, l.v1).pe > body.radius * 0.5) offer({ body: x.b, t: a.ut, r: x.p, v: l.v1 }, 0.05 * len(x.p));
    }
    return best ?? { kind: 'arc', b: pb };
  }
}

/** Position of the playhead over the recording. */
export class Playback {
  t = 0;
  live = true;
  playing = true;
  /** Universe seconds per second in replay; 0 plays by weight so coasts pass quickly. */
  speed = 0;
  /** True while the viewer itself is advancing time steadily. */
  steady = false;
  private rate = 0;
  private readonly store: Store;
  constructor(store: Store) {
    this.store = store;
  }

  get caughtUp(): boolean {
    return this.live && this.t >= this.store.end;
  }
  jumpToEnd(): void {
    this.t = this.store.end;
    this.rate = 0;
  }
  goLive(): void {
    this.live = true;
    this.playing = true;
    this.rate = 0;
  }
  seek(t: number): void {
    this.live = false;
    this.playing = false;
    this.t = clamp(t, this.store.start, this.store.end);
  }

  tick(dt: number): void {
    const s = this.store,
      end = s.end;
    if (this.t > end || this.t < s.start) this.t = this.live ? end : clamp(this.t, s.start, end);
    if (!this.playing) return;
    if (!this.live) {
      this.t = this.speed ? this.t + dt * this.speed : s.fromWeight(s.toWeight(this.t) + dt * 25);
      if (this.t >= end) {
        this.t = end;
        this.goLive();
      }
      return;
    }
    if (this.t >= end) {
      if (!this.steady) this.rate = 0;
      return;
    }
    const w = s.toWeight(this.t),
      gap = s.weightEnd - w;
    if (this.steady) this.rate += (gap / 0.6 - this.rate) * Math.min(1, dt * 3);
    else this.rate = Math.max(this.rate, 1, gap / Math.min(8, 0.6 + 1.5 * Math.log10(1 + gap)));
    const n = w + this.rate * dt;
    this.t = n >= s.weightEnd ? end : Math.max(this.t, s.fromWeight(n));
  }
}
