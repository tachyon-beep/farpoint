import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bodyAbs, makeSystem } from '../src/core/bodies.ts';
import { elementsToState, kepler, lambert, orbitInfo, timeToRadius } from '../src/core/orbit.ts';
import { nextEvent, predict, transition } from '../src/core/predict.ts';
import { rng } from '../src/core/rng.ts';
import { add, dist, len, type V3 } from '../src/core/vec.ts';

const MU = 3.5316e12;

test('one full period returns to the start within 1 m', () => {
  const r: V3 = [700e3, 0, 0],
    v: V3 = [0, 2300, 400],
    P = orbitInfo(MU, r, v).period;
  assert.ok(dist(kepler(MU, r, v, P * 0.999999999999).r, r) < 1);
});

test('universal propagation agrees with element propagation on ellipses and hyperbolas', () => {
  const R = rng(11);
  for (let i = 0; i < 20000; i++) {
    const pe = 10 ** (5 + 5 * R()),
      ecc = R() < 0.5 ? R() * 0.97 : 1.001 + R() ** 3 * 6,
      sma = pe / (1 - ecc),
      T = Math.sqrt(Math.abs(sma) ** 3 / MU),
      span = ecc < 1 ? 6 : 20;
    const el = { sma, ecc, inc: R() * 3, lan: R() * 6, argp: R() * 6, m0: 0, epoch: 0 },
      t0 = (R() - 0.5) * span * T,
      t1 = (R() - 0.5) * span * T;
    const a = elementsToState(MU, el, t0),
      b = elementsToState(MU, el, t1),
      c = kepler(MU, a.r, a.v, t1 - t0);
    assert.ok(dist(c.r, b.r) < 1e-6 * len(b.r), `ecc ${ecc} from ${t0} to ${t1}`);
  }
});

test('hyperbolic cases that once diverged stay finite and exact', () => {
  for (const [ecc, m0, m1] of [
    [1.0103, 1.31, 0.81],
    [1.0037, 0, -4.52],
    [1.0085, 7.91, 5.19],
  ])
    for (let pe = 1e4; pe < 1e10; pe *= 1.7) {
      const sma = pe / (1 - ecc),
        T = Math.sqrt(Math.abs(sma) ** 3 / MU),
        el = { sma, ecc, inc: 0.3, lan: 1, argp: 2, m0: 0, epoch: 0 },
        a = elementsToState(MU, el, m0 * T),
        b = elementsToState(MU, el, m1 * T);
      assert.ok(dist(kepler(MU, a.r, a.v, (m1 - m0) * T).r, b.r) < 1e-6 * len(b.r));
    }
});

test('Lambert solution flies to the requested point', () => {
  const R = rng(3);
  for (let i = 0; i < 300; i++) {
    const a: V3 = [7e5 * (1 + R()), 1e5 * R(), 5e4 * R()],
      ang = 0.3 + R() * 5.4,
      k = 1e6 * (1 + 3 * R()),
      b: V3 = [k * Math.cos(ang), k * Math.sin(ang), 1e5 * R()],
      tof = 900 + R() * 9000,
      s = lambert(MU, a, b, tof);
    if (!s) continue;
    assert.ok(dist(kepler(MU, a, s.v1, tof).r, b) < 1, `case ${i}`);
  }
});

test('timeToRadius finds the crossing in the right direction', () => {
  const r: V3 = [700e3, 0, 0],
    v: V3 = [0, 2700, 0],
    o = orbitInfo(MU, r, v),
    out = timeToRadius(o, 1e6, true)!,
    back = timeToRadius(o, 1e6, false)!;
  assert.ok(Math.abs(len(kepler(MU, r, v, out).r) - 1e6) < 1e-2 && Math.abs(len(kepler(MU, r, v, back).r) - 1e6) < 1e-2 && back > out);
  assert.equal(timeToRadius(o, 6e5, true), null);
});

test('seed changes planet positions but not masses or radii; same seed repeats', () => {
  const a = makeSystem(1),
    b = makeSystem(2),
    c = makeSystem(1);
  assert.ok(dist(bodyAbs(a, 'rusk', 0).r, bodyAbs(b, 'rusk', 0).r) > 1e8);
  assert.equal(a.bodies.rusk.mu, b.bodies.rusk.mu);
  assert.equal(a.bodies.rusk.radius, b.bodies.rusk.radius);
  assert.deepEqual(bodyAbs(a, 'rusk', 5e6), bodyAbs(c, 'rusk', 5e6));
});

test('a fast pass through a tiny sphere of influence is detected and conserves inertial state', () => {
  const sys = makeSystem(4),
    mote = sys.bodies.mote,
    mu = sys.bodies.veil.mu,
    at = 90000,
    m = elementsToState(mu, mote.orbit!, at);
  // Aim through the moon at 3 km/s relative, passing 60 km from its centre.
  const s = kepler(mu, add(m.r, [0, 0, 60e3]), [m.v[0] + 3000, m.v[1], m.v[2]], -at),
    c = { body: 'veil', t: 0, r: s.r, v: s.v },
    ev = nextEvent(sys, c);
  assert.equal(ev.type, 'enter');
  assert.equal(ev.body, 'mote');
  assert.ok(at - ev.t > 0 && at - ev.t < 60);
  const x = transition(sys, c, ev),
    was = kepler(mu, c.r, c.v, ev.t),
    p = elementsToState(mu, mote.orbit!, ev.t);
  assert.ok(dist(add(x.r, p.r), was.r) < 1e-3 && dist(add(x.v, p.v), was.v) < 1e-9);
  assert.ok(predict(sys, c, []).some((q) => q.conic.body === 'mote'));
});

test('encounter search agrees with brute force on trajectories aimed near moons', () => {
  const R = rng(9),
    sys = makeSystem(3),
    gap = (a: V3, b: V3): number => dist(a, b);
  let hits = 0,
    misses = 0;
  for (let i = 0; i < 400; i++) {
    const [body, id] = (
        [
          ['tellus', 'luma'],
          ['tellus', 'pip'],
          ['goliath', 'frost'],
          ['rusk', 'thorn'],
          ['veil', 'mote'],
          ['aurel', 'cinder'],
        ] as const
      )[i % 6],
      b = sys.bodies[body],
      m = sys.bodies[id],
      at = (m.orbit!.sma ** 1.5 / Math.sqrt(b.mu)) * (0.2 + R()),
      s = elementsToState(b.mu, m.orbit!, at),
      vc = len(s.v),
      k = m.soi * 1.6;
    const r: V3 = [s.r[0] + (R() - 0.5) * k, s.r[1] + (R() - 0.5) * k, s.r[2] + (R() - 0.5) * k],
      v: V3 = [
        s.v[0] * (0.3 + R() * 0.9) + (R() - 0.5) * vc * 0.4,
        s.v[1] * (0.3 + R() * 0.9) + (R() - 0.5) * vc * 0.4,
        (R() - 0.5) * vc * 0.2,
      ];
    const c0 = kepler(b.mu, r, v, -at * 0.9 * R()),
      c = { body, t: at * 0.1, r: c0.r, v: c0.v },
      o = orbitInfo(b.mu, c.r, c.v),
      kids = sys.children[body];
    if (
      o.pe < b.radius * 1.3 ||
      o.ap > b.soi ||
      kids.some((q) => gap(c.r, elementsToState(b.mu, sys.bodies[q].orbit!, c.t).r) < sys.bodies[q].soi)
    )
      continue;
    const ev = nextEvent(sys, c),
      span = Math.min(o.period, 4e8),
      N = 6000;
    let first = Infinity;
    for (let j = 1; j <= N && first === Infinity; j++) {
      const p = kepler(b.mu, c.r, c.v, (span * j) / N).r;
      for (const q of kids)
        if (gap(p, elementsToState(b.mu, sys.bodies[q].orbit!, c.t + (span * j) / N).r) < sys.bodies[q].soi * 0.9999)
          first = c.t + (span * j) / N;
    }
    if (first < Infinity) {
      hits++;
      assert.equal(ev.type, 'enter', `case ${i} ${id}`);
      assert.ok((ev.t <= first + 1 && first - ev.t <= span / N + 1) || ev.t < first, `case ${i}: ${ev.t} vs ${first}`);
    } else misses++;
  }
  assert.ok(hits > 60 && misses > 10, `${hits} hits, ${misses} misses`);
});

test('a nearly parabolic bound orbit is searched in bounded time', () => {
  const c = {
      body: 'aurel',
      t: 41029434.09877334,
      r: [-63493510538.85477, 11602819795.020432, 1256071108.7120218] as V3,
      v: [407.1020803228231, -5816.588819127586, 1523.0390291189387] as V3,
    },
    t0 = performance.now(),
    ev = nextEvent(makeSystem(7), c, true);
  assert.ok(ev.t <= c.t + 1e9 + 1);
  assert.ok(performance.now() - t0 < 1000);
});
