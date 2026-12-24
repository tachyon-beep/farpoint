import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, type Design } from '../src/core/design.ts';
import { compile } from '../src/core/expr.ts';
import { tick } from '../src/core/physics.ts';
import { kepler } from '../src/core/orbit.ts';
import { newUniverse, Sim } from '../src/core/sim.ts';
import { STOCK } from '../src/core/stock.ts';
import { airspeed, orbitOf, VARS } from '../src/core/telemetry.ts';
import { crewOf, def, massProps, topo, total } from '../src/core/vessel.ts';
import type { Vessel } from '../src/core/types.ts';
import { dist, dot, len } from '../src/core/vec.ts';
import { placeInOrbit } from '../src/missions/setup.ts';

const G0 = 9.80665;
const get = (s: Sim, v: Vessel, k: string): number => VARS[k][1](s.u, v);
const orbiter = (extra: Design['parts'] = []): Design => ({
  name: 'T',
  parts: [
    { id: 'core', part: 'probe-m' },
    { id: 'tank', part: 'tank-m-1000', on: 'core' },
    { id: 'eng', part: 'eng-loft', on: 'tank' },
    { id: 'sun', part: 'solar-s', on: 'tank', at: 'side', count: 4 },
    ...extra,
  ],
});
const inOrbit = (d: Design, o: Partial<Parameters<typeof placeInOrbit>[2]> = {}, seed = 1): { s: Sim; v: Vessel } => {
  const s = new Sim(newUniverse(seed));
  return { s, v: placeInOrbit(s, d, { body: 'tellus', pe: 100e3, ap: 100e3, id: 'x', ...o }) };
};

test('single-stage delta-v matches the rocket equation', () => {
  const r = check(orbiter()),
    s = r.stages![0],
    m0 = r.summary!.mass;
  assert.ok(Math.abs(s.dvVac / (345 * G0 * Math.log(m0 / (m0 - 1000))) - 1) < 0.01);
});

test('design errors are all listed and name close matches', () => {
  const r = check({
    name: 'Bad',
    parts: [
      { id: 'a', part: 'pod-1' },
      { id: 'b', part: 'heatshield', on: 'a' },
      { id: 'c', part: 'fin-s', on: 'a', at: 'top' },
      { id: 'd', part: 'dec-m', on: 'nope' },
    ],
  });
  assert.equal(r.ok, false);
  assert.equal(r.errors.length, 3);
  assert.match(r.errors[0], /shield-m/);
});

test('symmetry copies children with their parents', () => {
  const r = check({
    name: 'S',
    parts: [
      { id: 'c', part: 'probe-m' },
      { id: 't', part: 'tank-m-4000', on: 'c' },
      { id: 'd', part: 'dec-side', on: 't', at: 'side', count: 4 },
      { id: 'b', part: 'srb-m', on: 'd' },
    ],
  });
  assert.equal(r.craft!.parts.filter((p) => p.def === 'srb-m').length, 4);
  const xs = r.craft!.parts.filter((p) => p.def === 'srb-m').map((p) => p.pos);
  assert.ok(Math.abs(xs.reduce((n, p) => n + p[0], 0)) < 1e-9 && new Set(xs.map((p) => p.map((q) => q.toFixed(2)).join())).size === 4);
});

test('a decoupler blocks propellant and a fuel line drains the booster first', () => {
  const base: Design['parts'] = [
    { id: 'c', part: 'probe-m' },
    { id: 't', part: 'tank-m-1000', on: 'c' },
    { id: 'e', part: 'eng-lift', on: 't' },
    { id: 'd', part: 'dec-side', on: 't', at: 'side', count: 2 },
    { id: 'bt', part: 'tank-m-1000', on: 'd' },
  ];
  const burn = (fuelLines?: [string, string][]): { core: number; side: number } => {
    const s = new Sim(newUniverse(1)),
      c = check({ name: 'F', parts: base, stages: [['e'], ['d']], fuelLines }),
      v = s.launch(c.craft!, 'F', [], 0);
    v.throttle = 1;
    topo(v).engines[0].on = true;
    s.advance(10, { stop: 'none' });
    return {
      core: v.parts.find((p) => p.id === 't')!.res.methalox!,
      side: v.parts.filter((p) => p.id.startsWith('bt')).reduce((n, p) => n + p.res.methalox!, 0),
    };
  };
  const plain = burn(),
    fed = burn([['bt', 't']]);
  assert.ok(plain.core < 300 && plain.side === 2000);
  assert.ok(fed.core === 1000 && fed.side < 1300);
});

test('ticked coasting matches Kepler within the energy budget', () => {
  const { s, v } = inOrbit(orbiter()),
    r0 = v.r,
    v0 = v.v,
    mu = 3.5316e12,
    E = (): number => dot(v.v, v.v) / 2 - mu / len(v.r),
    e0 = E();
  for (let i = 0; i < 20000; i++) tick(s.u, v, 0.05);
  assert.ok(Math.abs(E() / e0 - 1) < 1e-6);
  assert.ok(dist(v.r, kepler(mu, r0, v0, 1000).r) < 5);
});

test('prograde hold settles within one degree', () => {
  const { s, v } = inOrbit(orbiter());
  v.att = { mode: 'normal' };
  v.settled = false;
  s.advance(120);
  s.commit();
  v.att = { mode: 'prograde' };
  v.settled = false;
  s.advance(120);
  assert.ok(get(s, v, 'pointing_error') < 1);
});

test('a finless vehicle without control departs from controlled flight; fins keep it straight', () => {
  const fly = (fins: boolean): number => {
    const parts: Design['parts'] = [
      { id: 'c', part: 'probe-s' },
      { id: 'a', part: 'adapter-sm', on: 'c' },
      { id: 'b', part: 'srb-l', on: 'a' },
      ...(fins ? [{ id: 'f', part: 'fin-m', on: 'b', at: 'side' as const, count: 4, offset: -3 }] : []),
    ];
    const s = new Sim(newUniverse(1)),
      c = check({ name: 'R', parts, stages: [['b']] }),
      v = s.launch(c.craft!, 'R', [], 0);
    for (const p of v.parts) p.res.ec = 0;
    v.dead = true;
    topo(v).engines[0].on = true;
    v.w = [0.02, 0, 0];
    s.advance(4, { stop: 'none' });
    v.w = [v.w[0] + 0.03, v.w[1], v.w[2]];
    let worst = 0;
    for (let i = 0; i < 50 && s.u.vessels.includes(v); i++) {
      s.advance(0.5, { stop: 'none' });
      const w = airspeed(s.u, v);
      worst = Math.max(
        worst,
        Math.acos(
          Math.min(
            1,
            dot(w, [
              2 * (v.q[0] * v.q[2] + v.q[3] * v.q[1]),
              2 * (v.q[1] * v.q[2] - v.q[3] * v.q[0]),
              1 - 2 * (v.q[0] ** 2 + v.q[1] ** 2),
            ]) / len(w),
          ),
        ) * 57.3,
      );
    }
    return worst;
  };
  const bare = fly(false),
    finned = fly(true);
  assert.ok(bare > 45, `bare ${bare}`);
  assert.ok(finned < 25, `finned ${finned}`);
});

const capsule = (shield: boolean): Design => ({
  name: 'Cap',
  parts: [
    { id: 'pod', part: 'pod-1' },
    { id: 'chute', part: 'chute-nose', on: 'pod', at: 'top' },
    ...(shield ? [{ id: 'sh', part: 'shield-m', on: 'pod' }] : []),
  ],
});
test('a shielded capsule survives orbital entry and lands softly; an unshielded one does not', () => {
  for (const shield of [true, false]) {
    const { s, v } = inOrbit(capsule(shield), { pe: 28e3, ap: 100e3, phase: 180, crew: ['Ada'] });
    v.att = { mode: 'surface_retrograde' };
    v.parts.find((p) => p.id === 'chute')!.used = true;
    for (let i = 0; i < 20 && !v.ground && s.u.vessels.includes(v); i++) s.advance(3000);
    if (shield) {
      assert.ok(v.ground && crewOf(v).length === 1);
      assert.ok(total(v, 'ablator') < 155 && total(v, 'ablator') > 5, `ablator ${total(v, 'ablator')}`);
    } else assert.equal(s.u.crew.Ada.status, 'lost');
  }
});

test('a hard impact destroys the vessel and states speed and tolerance', () => {
  const { s, v } = inOrbit(orbiter(), { body: 'luma', pe: -100e3, ap: 60e3, phase: 180 });
  s.advance(20000, { stop: 'none' });
  assert.ok(!s.u.vessels.includes(v));
  assert.match(s.u.events.find((e) => e.type === 'vessel_lost')!.msg, /m\/s vertical.*survives/);
});

test('advance until stops at the condition, also deep inside a long coast', () => {
  const { s, v } = inOrbit(orbiter(), { pe: 100e3, ap: 5e6 });
  const r = s.advance(1e6, { until: 'altitude > 3000000', vessel: v });
  assert.equal(r.reason, 'condition met');
  assert.ok(Math.abs(get(s, v, 'altitude') - 3e6) < 500);
});

test('flown path enters a moon SOI when predicted, and the primary changes', async () => {
  const { Session } = await import('../src/server/session.ts'),
    S = new Session({ mission: 'sandbox', assist: 'standard', seed: 5 }),
    v = placeInOrbit(S.sim, orbiter(), { body: 'tellus', pe: 100e3, ap: 100e3, id: 'x' });
  v.parts.find((p) => p.id === 'eng')!.on = true;
  const plan = S.call('plan_transfer', { target: 'luma', periapsis: 40000 });
  assert.ok(plan.ok, plan.text);
  const n = v.nodes.shift()!,
    { nodeVector } = await import('../src/core/guidance.ts'),
    { predict } = await import('../src/core/predict.ts'),
    { conicOf } = await import('../src/core/planner.ts');
  S.sim.advance(n.ut - S.sim.u.ut, { stop: 'none' });
  S.sim.commit();
  const k = nodeVector(3.5316e12, v.r, v.v, S.sim.u.ut, n);
  v.v = v.v.map((x, i) => x + k.dv[i]) as Vessel['v'];
  S.sim.touch(v);
  const hit = predict(S.sim.u.sys, conicOf(S.sim.u, v), []).find((p) => p.conic.body === 'luma')!;
  assert.ok(hit);
  const r = S.sim.advance(1e6);
  assert.equal(r.reason, 'event: soi_change');
  assert.equal(v.body, 'luma');
  assert.ok(Math.abs(S.sim.u.ut - hit.conic.t) < 1);
  assert.ok(Math.abs(orbitOf(S.sim.u, v).pe - S.sim.u.sys.bodies.luma.radius - 40000) < 2000);
});

test('a coasting vessel keeps exact time while another is under power, even when its state is touched', () => {
  const { s, v } = inOrbit(orbiter(), { pe: 119e3, ap: 121e3 }),
    r = v.r,
    vel = v.v,
    c = check(STOCK.find((d) => d.name === 'Courier')!),
    f = s.launch(c.craft!, 'C', [], 0);
  f.ap = { kind: 'ascent', phase: 'climb', data: { apo: 90e3, inc: 0 }, autoStage: true };
  for (let i = 0; i < 90; i++) {
    s.touch(v);
    s.advance(3.7, { stop: 'none' });
  }
  assert.ok(f.stats.maxAlt > 60e3);
  assert.ok(dist(v.r, kepler(3.5316e12, r, vel, s.u.ut).r) < 0.01, String(dist(v.r, kepler(3.5316e12, r, vel, s.u.ut).r)));
});

test('critical events raised by guidance stop time immediately', () => {
  const { s, v } = inOrbit(orbiter());
  v.prog = {
    src: { phases: [{ attitude: 'prograde', until: 'phase_time > 100' }] },
    phase: 0,
    tPhase: -1,
    fired: [],
    vars: {},
    done: false,
  };
  const r = s.advance(50000);
  assert.equal(r.reason, 'event: program_done');
  assert.ok(r.to < 110, String(r.to));
});

test('solar panels give nothing in shadow and a drained probe goes dead, then revives in sunlight', () => {
  const { s, v } = inOrbit(orbiter());
  let dark = 0,
    light = 0;
  for (const p of v.parts) if (p.res.ec) p.res.ec = 0.5;
  for (let i = 0; i < 60; i++) {
    s.advance(40, { stop: 'none' });
    if (v.dead) dark++;
    else light++;
  }
  assert.ok(dark > 5 && light > 5, `dark ${dark} light ${light}`);
});

test('losing a crewed part records the crew as lost and splits the stack', async () => {
  const { s, v } = inOrbit(orbiter([{ id: 'cab', part: 'can-1', on: 'eng' }]), { crew: ['Bex'] }),
    { destroy } = await import('../src/core/structure.ts');
  destroy(s, v, ['cab'], 'test');
  assert.equal(s.u.crew.Bex.status, 'lost');
  assert.ok(s.u.vessels.includes(v) && !v.parts.some((p) => p.id === 'cab'));
});

test('stock vehicles are valid, stable and able to lift off', () => {
  for (const d of STOCK) {
    const r = check(d);
    assert.ok(r.ok, d.name);
    assert.ok(r.summary!.staticMargin > 0, d.name);
    assert.ok(r.stages![0].twrAsl > 1.15, d.name);
  }
});

test('mass is conserved between tanks and the propellant ledger', () => {
  const { s, v } = inOrbit(orbiter()),
    m = massProps(v).m;
  v.parts.find((p) => def(p).engine)!.on = true;
  v.throttle = 1;
  s.advance(20, { stop: 'none' });
  assert.ok(Math.abs(m - massProps(v).m - s.u.propellant) < 1e-6 && s.u.propellant > 300);
});

test('expressions: precedence, functions, tables and errors', () => {
  const ev = (e: string, x = 0): number => compile(e).run(() => x);
  assert.equal(ev('2+3*4^2/8-1'), 7);
  assert.equal(ev('-2^2'), -4);
  assert.equal(ev('1 < 2 && !(3 == 4) ? 5 : 6'), 5);
  assert.equal(ev('10-3-2'), 5);
  assert.equal(ev('interp(a, 0,90, 10,45, 20,0)', 15), 22.5);
  assert.equal(ev('interp(a, 0,90, 10,45)', 99), 45);
  assert.ok(Math.abs(ev('sin(30)') - 0.5) < 1e-12);
  for (const bad of ['2 +', 'foo(1)', '(1', '1 2', 'constructor(1)', 'interp(1,2)']) assert.throws(() => compile(bad), /Expression/, bad);
});
