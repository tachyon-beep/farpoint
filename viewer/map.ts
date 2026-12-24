import * as THREE from 'three';
import { type V3, add, cross, len, norm, perp, scale, sub } from '../src/core/vec.ts';
import { type Body, type System, bodyAbs, bodyState } from '../src/core/bodies.ts';
import { kepler, orbitInfo } from '../src/core/orbit.ts';
import type { PatchView, VesselView } from '../src/server/contract.ts';
import { OrbitCam } from './camera.ts';
import { circlePoints, conicPoints, LinePool } from './lines.ts';
import { Globe } from './planet.ts';
import { fmtDist, fmtEta, fmtSpeed } from './format.ts';
import type { Focus, Overlay } from './overlay.ts';
import type { Pose, Store } from './store.ts';

/** One colour per successive patch: current orbit first, then what follows. */
export const PATCH_COLORS = ['#4fc3f7', '#ffb454', '#c792ea', '#7fd88f', '#ff8a80', '#ffe082'];
export const DEBRIS = '#7b8794',
  OTHER = '#8fa3b5',
  ROCK = '#d6a77a';
const col = new Map<string, THREE.Color>();
const color = (s: string): THREE.Color => {
  let c = col.get(s);
  if (!c) col.set(s, (c = new THREE.Color(s)));
  return c;
};
const tint = (hue: string): string => '#' + color(hue).clone().lerp(color('#ffffff'), 0.25).getHexString();

export class MapView {
  readonly scene = new THREE.Scene();
  readonly cam = new OrbitCam({ yaw: 0.35, pitch: 0.75, dist: 3e6, min: 100, max: 6e11 });
  focus: Focus | null = null;
  private globes = new Map<string, Globe>();
  private readonly lines = new LinePool();
  private sys: System | null = null;
  /** Pixels a length r spans at a place; markers closer than a few pixels to their body are left out. */
  private size: (r: number, rel: V3) => number = () => 0;

  constructor(stars: THREE.Object3D) {
    this.scene.add(stars, this.lines.group);
  }

  reset(sys: System): void {
    for (const g of this.globes.values()) {
      g.mesh.removeFromParent();
      g.dispose();
    }
    this.globes.clear();
    this.sys = sys;
    for (const id of sys.order) {
      const g = new Globe(sys.bodies[id]);
      this.globes.set(id, g);
      this.scene.add(g.mesh);
    }
    this.focus = null;
  }
  /** Centres on an object and picks a distance that shows its surroundings. */
  look(f: Focus, pose?: Pose): void {
    const sys = this.sys,
      from = this.focus;
    this.focus = f;
    if (!sys || (from?.kind === f.kind && from.id === f.id)) return;
    // The old focus may have a larger closest distance; update() sets the right one.
    this.cam.min = 100;
    if (f.kind === 'body') {
      const b = sys.bodies[f.id];
      this.cam.jump(b.kind === 'star' ? 6e10 : b.radius * 5);
    } else if (pose) {
      const b = sys.bodies[pose.body],
        o = orbitInfo(b.mu, pose.r, pose.v),
        size = o.ecc < 1 ? Math.min(o.ap, b.soi * 1.5) : Math.min(len(pose.r) * 3, b.soi);
      this.cam.jump(pose.ground ? b.radius * 4 : Math.max(b.radius * 3, size * 2.8));
    }
  }

  update(t: number, dt: number, aspect: number, height: number, poses: Pose[], store: Store, selected: string | null, over: Overlay): void {
    const sys = this.sys!,
      abs = new Map(sys.order.map((id) => [id, bodyAbs(sys, id, t).r]));
    if (this.focus?.kind === 'vessel' && !poses.some((p) => p.id === this.focus!.id)) this.focus = null;
    this.focus ??= { kind: 'body', id: sys.home };
    const fp = this.focus.kind === 'vessel' ? poses.find((p) => p.id === this.focus!.id)! : null;
    const origin = fp ? add(abs.get(fp.body)!, fp.r) : abs.get(this.focus.id)!,
      home = fp ? fp.body : this.focus.id;
    this.cam.min = fp ? 100 : sys.bodies[home].radius * 1.15;
    this.cam.goal = Math.max(this.cam.goal, this.cam.min);
    this.cam.update([0, 0, 1], dt, aspect);
    const cam = this.cam.cam,
      px = height / 2 / Math.tan((cam.fov * Math.PI) / 360),
      size = (r: number, rel: V3): number => (r / Math.max(1, len(sub(rel, this.cam.pos)))) * px;
    this.size = size;
    this.lines.begin();

    for (const id of sys.order) {
      const b = sys.bodies[id],
        pos = abs.get(id)!,
        rel = sub(pos, origin),
        R = size(b.radius, rel),
        g = this.globes.get(id)!,
        focused = this.focus.kind === 'body' && this.focus.id === id;
      g.mesh.visible = R > 0.4;
      if (g.mesh.visible) g.place(rel, t, b.parent ? scale(norm(pos), -1) : [1, 0, 0], R > 28);
      let orbitPx = Infinity;
      if (b.orbit && b.parent) {
        const pRel = sub(abs.get(b.parent)!, origin);
        orbitPx = size(b.orbit.sma, pRel);
        // Moon systems appear once they are wide enough to read.
        if (orbitPx > 14) {
          const s = bodyState(sys, id, t),
            k = Math.min(1, (orbitPx - 14) / 30),
            deep = Math.max(0.25, Math.min(1, (40 * height) / orbitPx));
          this.lines
            .next(focused ? 1.8 : 1.2, 0.62 * k * deep)
            .set(conicPoints(sys.bodies[b.parent].mu, s.r, s.v, t, null, Infinity), pRel, color(b.hue), 0.3);
        }
        if (id === home && Number.isFinite(b.soi)) {
          const face = norm(sub(this.cam.pos, rel)),
            a = perp(face);
          if (size(b.soi, rel) > 24) this.lines.next(1.1, 0.5).set(circlePoints(b.soi, a, cross(face, a)), rel, color('#5b7083'), 1, true);
          if (size(b.soi, rel) > 60)
            over.add({ rel: add(rel, scale(a, b.soi)), label: `${b.name} SOI`, color: '#8497a8', shape: 'none', rank: 1, gap: 4 });
          if (b.atm && R > 40) this.lines.next(1, 0.4).set(circlePoints(b.radius + b.atm.height, a, cross(face, a)), rel, color('#7fb4d8'));
        }
      }
      if (orbitPx > 26 || !b.parent || focused)
        over.add({
          rel,
          label: b.name,
          color: tint(b.hue),
          shape: R < 4 ? 'dot' : 'none',
          rank: focused ? 8 : b.kind === 'moon' ? 3 : 5,
          pick: { kind: 'body', id },
          gap: R < 4 ? 9 : Math.min(R + 8, 90),
        });
    }

    for (const p of poses) {
      const at = store.viewAt(p.id, t),
        v = at?.view,
        b = sys.bodies[p.body],
        base = sub(abs.get(p.body)!, origin),
        rel = add(base, p.r),
        sel = p.id === selected,
        junk = v?.kind === 'debris',
        rock = v?.kind === 'rock',
        hue = junk ? DEBRIS : rock ? ROCK : OTHER;
      if (size(len(p.r), base) < 12 && !sel) continue;
      over.add({
        rel,
        label: junk && !sel ? undefined : (v?.name ?? p.id),
        sub: !sel ? undefined : p.ground ? `On ${b.name}` : `${fmtDist(len(p.r) - b.radius)}  ${fmtSpeed(len(p.v))}`,
        color: sel ? '#ffffff' : hue,
        shape: junk ? 'dot' : rock ? 'rock' : 'craft',
        rank: sel ? 10 : junk ? 0 : 6,
        pick: { kind: 'vessel', id: p.id },
        dim: junk,
      });
      if (p.ground || len(p.v) < 1) continue;
      if (!sel) {
        this.lines.next(1, junk ? 0.22 : 0.45).set(conicPoints(b.mu, p.r, p.v, t, null, b.soi), base, color(hue), 0.4);
        continue;
      }
      const patches = v && this.usable(sys, v, p, t);
      if (patches) this.drawPatches(patches, p, t, v, abs, origin, over);
      else {
        this.lines.next(2, 0.95).set(conicPoints(b.mu, p.r, p.v, t, null, b.soi), base, color(PATCH_COLORS[0]), 0.45);
        this.apsides(b, p.r, p.v, t, null, base, PATCH_COLORS[0], over, t);
      }
    }
    this.lines.end();
    over.draw(cam);
  }

  /** The predicted path is drawn only while the shown state still lies on it. */
  private usable(sys: System, v: VesselView, p: Pose, t: number): PatchView[] | null {
    const i = v.patches.findIndex((q, k) => q.body === p.body && t < (q.end ?? Infinity) + 1e-3 && (k === 0 || t >= q.t - 1e-3)),
      q = v.patches[i];
    if (!q) return null;
    const s = kepler(sys.bodies[q.body].mu, q.r, q.v, t - q.t);
    return len(sub(s.r, p.r)) < 2e-3 * len(p.r) && len(sub(s.v, p.v)) < 0.01 * len(p.v) ? v.patches.slice(i) : null;
  }

  private drawPatches(patches: PatchView[], p: Pose, t: number, v: VesselView, abs: Map<string, V3>, origin: V3, over: Overlay): void {
    const sys = this.sys!;
    patches.forEach((q, i) => {
      const b = sys.bodies[q.body],
        c = PATCH_COLORS[i % PATCH_COLORS.length],
        base = sub(abs.get(q.body)!, origin),
        r = i ? q.r : p.r,
        vel = i ? q.v : p.v,
        t0 = i ? q.t : t;
      this.lines.next(i ? 1.8 : 2.2, 0.95).set(conicPoints(b.mu, r, vel, t0, q.end, b.soi), base, color(c), i ? 0.75 : 0.5);
      this.apsides(b, r, vel, t0, q.end, base, c, over, t);
      if (q.end === null) return;
      const end = kepler(b.mu, r, vel, q.end - t0).r,
        rel = add(base, end),
        eta = fmtEta(q.end - t),
        next = patches[i + 1];
      if (this.size(len(end), base) < (q.reason === 'node' ? 4 : 16)) return;
      if (q.reason === 'node') {
        const n = v.nodes.reduce((a, x) => (Math.abs(x.ut - q.end!) < Math.abs(a.ut - q.end!) ? x : a), v.nodes[0]);
        over.add({ rel, label: n ? `Node ${n.id}: ${fmtSpeed(n.dv)}` : 'Node', sub: eta, color: '#ffd54f', shape: 'node', rank: 9 });
      } else if (q.reason === 'impact') over.add({ rel, label: 'Impact', sub: eta, color: '#ff6b5e', shape: 'cross', rank: 9 });
      else if (q.reason === 'air') over.add({ rel, label: 'Atmosphere entry', sub: eta, color: '#ff9f5a', shape: 'cross', rank: 8 });
      else if (next && next.body !== q.body) {
        const into = q.reason === 'enter',
          nb = sys.bodies[next.body];
        over.add({
          rel,
          label: into ? `${nb.name} encounter` : `${b.name} escape`,
          sub: eta,
          color: PATCH_COLORS[(i + 1) % PATCH_COLORS.length],
          shape: 'ring',
          rank: 8,
        });
        // Where the moon or planet will be when the vessel arrives.
        if (into)
          over.add({
            rel: add(base, bodyState(sys, next.body, q.end).r),
            label: `${nb.name} at encounter`,
            color: tint(nb.hue),
            shape: 'ring',
            rank: 2,
            dim: true,
          });
      }
    });
    // Nodes too far ahead for a drawn patch are still marked on the present orbit.
    for (const n of v.nodes)
      if (n.ut > t && !patches.some((q) => q.end !== null && Math.abs(q.end - n.ut) < 1)) {
        const q = patches.find((x) => n.ut >= x.t && (x.end === null || n.ut <= x.end));
        if (!q) continue;
        const base = sub(abs.get(q.body)!, origin),
          r = kepler(sys.bodies[q.body].mu, q.r, q.v, n.ut - q.t).r;
        if (this.size(len(r), base) >= 4)
          over.add({
            rel: add(base, r),
            label: `Node ${n.id}: ${fmtSpeed(n.dv)}`,
            sub: fmtEta(n.ut - t),
            color: '#ffd54f',
            shape: 'node',
            rank: 9,
          });
      }
  }

  private apsides(b: Body, r: V3, v: V3, t0: number, end: number | null, base: V3, c: string, over: Overlay, now: number): void {
    const o = orbitInfo(b.mu, r, v, t0),
      stop = end ?? Infinity;
    // Near-circular orbits have no meaningful apsides to point at.
    if (o.ecc < 2e-4) return;
    const mark = (dt: number, name: string, shape: 'up' | 'down', R: number): void => {
      if (dt < 0 || t0 + dt > stop || !Number.isFinite(dt) || (R < 0 && shape === 'up') || this.size(R + b.radius, base) < 16) return;
      over.add({
        rel: add(base, kepler(b.mu, r, v, dt).r),
        label: `${name} ${fmtDist(R)}`,
        sub: fmtEta(t0 + dt - now),
        color: c,
        shape,
        rank: 7,
      });
    };
    if (o.ecc < 1 && o.ap < b.soi) mark(o.tAp, 'Ap', 'up', o.ap - b.radius);
    if (o.pe > b.radius * 0.98 || o.ecc >= 1) mark(o.tPe, 'Pe', 'down', o.pe - b.radius);
  }
}
