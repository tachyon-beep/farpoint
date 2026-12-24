import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, type Design } from '../src/core/design.ts';
import { orbitInfo } from '../src/core/orbit.ts';
import { portPose, VARS } from '../src/core/telemetry.ts';
import { dock } from '../src/core/structure.ts';
import type { Vessel } from '../src/core/types.ts';
import { angleBetween, len, norm, sub } from '../src/core/vec.ts';
import { crewOf, def, total } from '../src/core/vessel.ts';
import { placeInOrbit } from '../src/missions/setup.ts';
import { Session } from '../src/server/session.ts';

const ok = (s: Session, t: string, a: unknown = {}): any => {
  const r = s.call(t, a);
  assert.ok(r.ok, `${t}: ${r.text}`);
  return r.data;
};
const no = (s: Session, t: string, a: unknown, re: RegExp): void => {
  const r = s.call(t, a);
  assert.equal(r.ok, false, `${t} should fail`);
  assert.match(r.text, re);
};
const box = (assist: 'manual' | 'standard' | 'full' = 'full'): Session => new Session({ mission: 'sandbox', assist });
const put = (
  s: Session,
  id: string,
  parts: Design['parts'],
  o: Partial<Parameters<typeof placeInOrbit>[2]> = {},
  stages?: string[][],
): Vessel => placeInOrbit(s.sim, { name: id.toUpperCase(), parts, stages }, { body: 'tellus', pe: 1e5, ap: 1e5, id, ...o });
const probe: Design['parts'] = [
  { id: 'c', part: 'probe-m' },
  { id: 'r', part: 'rtg', on: 'c', at: 'side', count: 2 },
];

test('landing rehearsal ends for a released payload and for shallow repeated entries', () => {
  const s = box(),
    v = put(
      s,
      'p',
      [...probe, { id: 'd', part: 'dec-m', on: 'c' }, { id: 'c2', part: 'probe-m', on: 'd' }, { id: 't', part: 'tank-m-500', on: 'c2' }],
      { pe: 3e4 },
      [['d']],
    );
  ok(s, 'stage', { vessel: 'p' });
  const freed = s.sim.u.vessels.find((x) => x !== v && x.kind === 'craft')!;
  assert.equal(freed.parts[0].id, 'c2', 'the payload sheds the spent decoupler');
  ok(s, 'predict_landing', { vessel: freed.id });
  const t = box();
  put(t, 'q', probe, { pe: 68500, ap: 1e6 });
  assert.match(ok(t, 'predict_landing').result, /repeated passes/);
});

test('a flyby counts however the caller splits the coast', () => {
  const fly = (step: number): boolean => {
    const s = new Session({ mission: 'luma-flyby', assist: 'full' }),
      v = put(s, 'p', probe, { body: 'luma', pe: 29e3, ap: 29e3 }),
      k = 1.55;
    v.v = v.v.map((x) => x * k) as Vessel['v'];
    const mu = 7.05e10,
      o = orbitInfo(mu, v.r, v.v);
    assert.ok(o.ecc > 1);
    s.sim.touch(v);
    // Rewind to well before periapsis by mirroring the outbound leg.
    s.sim.advance(3000, { stop: 'none' });
    const w = s.sim.u.vessels[0];
    w.v = w.v.map((x) => -x) as Vessel['v'];
    s.sim.touch(w);
    s.sim.u.mission.done = {};
    for (let t = 0; t < 9000; t += step) s.sim.advance(step, { stop: 'none' });
    return 'close' in s.sim.u.mission.done;
  };
  assert.equal(fly(9000), true);
  assert.equal(fly(100), true);
});

test('undocking a chained assembly separates the right vessel and keeps ids straight', () => {
  const s = box(),
    ship = (id: string, heavy: number): Vessel =>
      put(s, id, [
        { id: id + 'core', part: 'probe-m' },
        { id: id + '1', part: 'dock-m', on: id + 'core', at: 'top' },
        { id: id + 't', part: 'mono-m', on: id + 'core', fill: heavy },
        { id: id + '2', part: 'dock-m', on: id + 't' },
      ]),
    a = ship('a', 0),
    b = ship('b', 0),
    c = ship('c', 1);
  dock(s.sim, a, 'a1', b, 'b1');
  dock(s.sim, c, 'c1', a, 'b2');
  assert.equal(s.sim.u.vessels.length, 1);
  assert.equal(c.parts.length, 12);
  ok(s, 'part_action', { vessel: 'c', action: 'undock', part: 'a1' });
  const has = (id: string): string[] =>
    s.sim.u.vessels
      .find((v) => v.id === id)!
      .parts.map((p) => p.id)
      .sort();
  assert.deepEqual(has('a'), ['a1', 'a2', 'acore', 'at']);
  assert.deepEqual(has('c'), ['b1', 'b2', 'bcore', 'bt', 'c1', 'c2', 'ccore', 'ct']);
  ok(s, 'part_action', { vessel: 'c', action: 'undock', part: 'c1' });
  assert.deepEqual(has('b'), ['b1', 'b2', 'bcore', 'bt']);
  assert.deepEqual(has('c'), ['c1', 'c2', 'ccore', 'ct']);
});

test('docked hulls meet face to face', () => {
  const s = box(),
    a = put(s, 'a', [
      { id: 'x', part: 'probe-m' },
      { id: 'p', part: 'dock-m', on: 'x', at: 'top' },
    ]),
    b = put(s, 'b', [
      { id: 'y', part: 'probe-m' },
      { id: 'q', part: 'dock-m', on: 'y', at: 'top' },
    ]);
  void b;
  const face = portPose(a, 'p')!;
  dock(s.sim, a, 'p', b, 'q');
  const z = a.parts.map((p) => p.pos[2]),
    order = a.parts
      .slice()
      .sort((m, n) => m.pos[2] - n.pos[2])
      .map((p) => p.id);
  assert.deepEqual(order, ['x', 'p', 'q', 'y']);
  assert.equal(new Set(z.map((k) => k.toFixed(3))).size, 4);
  assert.ok(len(sub(face.r, a.r)) < 1);
});

test('impossible designs are refused: floating side parts and exploding symmetry', () => {
  assert.match(
    check({
      name: 'x',
      parts: [
        { id: 'p', part: 'pod-1' },
        { id: 't', part: 'thermometer', on: 'p', at: 'side', offset: -25000 },
      ],
    }).errors[0],
    /offset/,
  );
  const parts: Design['parts'] = [{ id: 'p0', part: 'tank-m-500' }];
  for (let i = 1; i < 7; i++) parts.push({ id: 'p' + i, part: 'tank-m-500', on: 'p' + (i - 1), at: 'side', count: 12 });
  assert.match(check({ name: 'x', parts }).errors[0], /400 parts/);
});

test('absurd times are refused instead of hanging', () => {
  const s = box();
  put(s, 'p', probe);
  no(s, 'plan_transfer', { target: 'luma', periapsis: 5e4, after_ut: 1e18 }, /ahead/);
  no(s, 'add_node', { ut: 1e19, prograde: 870 }, /ahead/);
  no(s, 'plan_maneuver', { kind: 'circularize', at: 'ut:abc' }, /not a usable/);
  no(s, 'plan_maneuver', { kind: 'circularize', at: 'altitude:x' }, /not a number/);
});

test('clearing the target ends a velocity match without stopping time', () => {
  const s = box();
  put(s, 'a', [...probe, { id: 'e', part: 'eng-loft', on: 'c' }]);
  put(s, 'b', probe, { phase: 1 });
  ok(s, 'set_target', { vessel: 'a', target: 'b' });
  ok(s, 'autopilot', { vessel: 'a', mode: 'match' });
  s.sim.u.vessels[0].target = null;
  assert.equal(ok(s, 'advance', { seconds: 100 }).reason, 'event: autopilot_failed');
  ok(s, 'advance', { seconds: 100 });
});

test('a vessel without charge or gas cannot turn', () => {
  for (const rcs of [false, true]) {
    const s = box(),
      v = put(
        s,
        'p',
        [
          { id: 'pod', part: 'pod-1' },
          { id: 'j', part: 'rcs-quad', on: 'pod', at: 'side', count: 4 },
        ],
        { crew: ['Ada'] },
      );
    for (const p of v.parts) {
      p.res.ec = 0;
      p.res.mono = 0;
    }
    ok(s, 'set_controls', { attitude: 'normal', rcs });
    const before = v.q.slice();
    ok(s, 'advance', { seconds: 60 });
    const n = s.sim.u.vessels[0];
    assert.ok(
      angleBetween(
        [2 * (n.q[0] * n.q[2] + n.q[3] * n.q[1]), 2 * (n.q[1] * n.q[2] - n.q[3] * n.q[0]), 1 - 2 * (n.q[0] ** 2 + n.q[1] ** 2)],
        norm(n.v),
      ) < 0.3,
      String(before),
    );
  }
});

test('flying into rising ground is an impact even while climbing', () => {
  const s = box(),
    v = put(s, 'p', probe, { body: 'luma', pe: 1500, ap: 30e3, inc: 20 });
  let low = 0;
  s.sim.watch = () => {
    if (s.sim.u.vessels.includes(v)) low = Math.min(low, VARS.agl[1](s.sim.u, v));
  };
  s.sim.advance(9000, { stop: 'none' });
  assert.ok(!s.sim.u.vessels.includes(v));
  assert.ok(low > -25, String(low));
});

test('nearly vertical bound paths fall back instead of escaping', () => {
  const o = orbitInfo(7.05e10, [308e3, 0, 0], [100, 0.001, 0]);
  assert.ok(Number.isFinite(o.ap) && Number.isFinite(o.period) && o.ap < 400e3);
  const s = box(),
    v = put(s, 'p', probe, { body: 'luma' });
  v.r = [308e3, 0, 0];
  v.v = [100, 0.001, 0];
  s.sim.touch(v);
  s.sim.advance(20000, { stop: 'none' });
  assert.ok(!s.sim.u.vessels.includes(v));
});

test('engines released in the stage that lights them do ignite', () => {
  const s = box(),
    v = put(
      s,
      'p',
      [
        ...probe,
        { id: 'd', part: 'dec-m', on: 'c' },
        { id: 'c2', part: 'probe-m', on: 'd' },
        { id: 't', part: 'tank-m-500', on: 'c2' },
        { id: 'e', part: 'eng-loft', on: 't' },
      ],
      {},
      [['d', 'e']],
    );
  ok(s, 'stage', { vessel: 'p' });
  assert.ok(s.sim.u.vessels.find((x) => x.id !== v.id && x.kind === 'craft')!.parts.find((p) => p.id === 'e')!.on);
});

test('resource bookkeeping does not depend on call length and gives nothing for free', () => {
  const made = (step: number): number => {
    const s = box(),
      v = put(s, 'p', [
        ...probe,
        { id: 'g', part: 'rtg', on: 'c', at: 'side', count: 8, angle: 20 },
        { id: 't', part: 'tank-m-500', on: 'c', fill: 0 },
        { id: 'o', part: 'ore-tank', on: 't' },
        { id: 'f', part: 'refinery', on: 'o' },
      ]);
    v.parts.find((p) => p.id === 'o')!.res.ore = 1500;
    v.parts.find((p) => p.id === 'f')!.on = true;
    for (let t = 0; t < 3600; t += step) s.sim.advance(step, { stop: 'none' });
    return total(v, 'methalox');
  };
  const a = made(3600),
    b = made(60);
  assert.ok(a > 100 && Math.abs(a / b - 1) < 0.05, `${a} ${b}`);
  const s = box(),
    v = put(s, 'p', [
      { id: 'c', part: 'probe-m' },
      { id: 'f', part: 'fuelcell', on: 'c', at: 'side' },
      { id: 'b', part: 'bat-m', on: 'c' },
    ]);
  for (const p of v.parts) if (p.res.ec) p.res.ec = 5;
  v.parts.find((p) => p.id === 'f')!.on = true;
  s.sim.advance(50, { stop: 'none' });
  assert.ok(total(v, 'ec') <= 10);
});

test('a dead relay does not relay, and recovery never refunds more than was paid', () => {
  const s = box(),
    far = put(s, 'far', [...probe], { pe: 9e7, ap: 9e7 }),
    relay = put(
      s,
      'rel',
      [
        { id: 'c', part: 'probe-m' },
        { id: 'd', part: 'relay-l', on: 'c', at: 'side' },
      ],
      { pe: 8.9e7, ap: 8.9e7 },
    );
  s.sim.advance(1, { stop: 'none' });
  assert.match(far.link.via, /relay/);
  s.sim.commit();
  for (const p of relay.parts) if (p.res.ec) p.res.ec = 0;
  s.sim.advance(5, { stop: 'none' });
  s.sim.advance(5, { stop: 'none' });
  assert.equal(far.link.ok, false);
  const t = box(),
    l = ok(t, 'launch', { design: 'Courier' }),
    pad = t.sim.u.vessels[0];
  for (const p of pad.parts) if (def(p).cat === 'tank') p.res.methalox = p.cap.methalox;
  ok(t, 'recover_vessel', { vessel: l.vessel });
  assert.ok(t.sim.u.recovered < t.sim.u.spent);
  assert.equal(crewOf(pad).length, 0);
});

test('queued translation is dropped on the ground and on power loss, so time keeps its pace', () => {
  const s = box();
  ok(s, 'launch', { design: 'Tug' });
  ok(s, 'upload_program', { program: { phases: [{ do: ['translate:1;0;0'] }] } });
  const t0 = performance.now();
  ok(s, 'advance', { seconds: 2e5, stop_on: 'none' });
  assert.ok(performance.now() - t0 < 3000);
  assert.equal(s.sim.u.vessels[0].push, null);
});
