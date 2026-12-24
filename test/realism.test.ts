import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Design } from '../src/core/design.ts';
import { DAY, flares, wind, REALISTIC } from '../src/core/environment.ts';
import { doseRate } from '../src/core/hazards.ts';
import { qbetween } from '../src/core/vec.ts';
import { sunDir } from '../src/core/environment.ts';
import type { Vessel } from '../src/core/types.ts';
import { total } from '../src/core/vessel.ts';
import { dock, undock } from '../src/core/structure.ts';
import { placeInOrbit } from '../src/missions/setup.ts';
import { replay } from '../src/server/replay.ts';
import { Session } from '../src/server/session.ts';
import { runReference } from '../src/eval/reference.ts';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { compareSplit, referenceLog } from '../src/eval/splits.ts';
import { Sim } from '../src/core/sim.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ok = (s: Session, t: string, a: unknown = {}): any => {
  const r = s.call(t, a);
  assert.ok(r.ok, `${t}: ${r.text}`);
  return r.data;
};
const no = (s: Session, t: string, a: unknown, re: RegExp): void => {
  const h = s.sim.hash(),
    r = s.call(t, a);
  assert.equal(r.ok, false, `${t} should fail`);
  assert.match(r.text, re);
  assert.equal(s.sim.hash(), h);
};
const real = (seed = 1, only?: Partial<typeof REALISTIC>): Session => {
  const s = new Session({ mission: 'sandbox', assist: 'full', seed, realism: 'realistic' });
  if (only)
    Object.assign(
      s.sim.u.realism,
      { failures: false, lifeSupport: false, storms: false, winds: false, loads: false, engines: false, comms: false },
      only,
    );
  return s;
};
const put = (s: Session, id: string, parts: Design['parts'], o: Partial<Parameters<typeof placeInOrbit>[2]> = {}): Vessel =>
  placeInOrbit(s.sim, { name: id.toUpperCase(), parts }, { body: 'tellus', pe: 1e5, ap: 1e5, id, ...o });
const crewed: Design['parts'] = [
  { id: 'pod', part: 'pod-3' },
  { id: 'r', part: 'rtg', on: 'pod', at: 'side', count: 2 },
];

test('classic missions have no hazards at all', () => {
  const s = new Session({ mission: 'sandbox' });
  put(s, 'c', crewed, { crew: ['Ada'], pe: 3e6, ap: 3e6 });
  s.sim.advance(60 * DAY, { stop: 'none' });
  assert.equal(total(s.sim.u.vessels[0], 'supplies'), 45);
  assert.equal(s.sim.u.crew.Ada.dose ?? 0, 0);
  assert.equal(s.sim.u.events.filter((e) => /anomaly|flare|supplies/.test(e.type)).length, 0);
});

test('hazard outcomes do not depend on how time is split', () => {
  const run = (steps: number[]): string => {
    const s = real(3);
    put(
      s,
      'c',
      [
        ...crewed,
        { id: 'ant', part: 'ant-s', on: 'pod', at: 'side', count: 4 },
        { id: 'sun', part: 'solar-s', on: 'pod', at: 'side', count: 6 },
        { id: 't', part: 'tank-l-4000', on: 'pod' },
      ],
      { crew: ['Ada', 'Bex'], pe: 5e6, ap: 5e6 },
    );
    let i = 0;
    while (s.sim.u.ut < 14 * DAY - 1) s.sim.advance(Math.min(steps[i++ % steps.length], 14 * DAY - s.sim.u.ut), { stop: 'none' });
    const v = s.sim.u.vessels[0];
    return JSON.stringify([
      v.parts.map((p) => p.fault),
      s.sim.u.events.filter((e) => /anomaly|flare/.test(e.type)).map((e) => [e.type, Math.round(e.ut)]),
      Math.round((s.sim.u.crew.Ada.dose ?? 0) * 20),
      Math.round(total(v, 'supplies')),
    ]);
  };
  const a = run([14 * DAY]),
    b = run([777, 40000, 5]);
  assert.equal(a, b);
});

test('the same launch fails the same way, and better parts fail less', () => {
  const faults = (seed: number, quality: string): number => {
    let n = 0;
    for (let i = 0; i < 1; i++) {
      const s = real(seed, { failures: true });
      ok(s, 'launch', { design: 'Prospector', quality });
      n += s.sim.u.vessels[0].parts.filter((p) => p.fate).length;
    }
    return n;
  };
  let std = 0,
    high = 0;
  for (let k = 1; k <= 60; k++) {
    const a = faults(k, 'standard');
    assert.equal(a, faults(k, 'standard'));
    std += a;
    high += faults(k, 'high');
  }
  assert.ok(std > 15 && high < std * 0.6, `${std} ${high}`);
});

test('latent failures are never revealed by any reading tool', () => {
  const s = real(1, { failures: true });
  let v: Vessel | undefined;
  for (let k = 1; k < 40 && !v; k++) {
    s.start('sandbox', 'full', k, 'realistic');
    ok(s, 'launch', { design: 'Prospector' });
    if (s.sim.u.vessels[0].parts.some((p) => p.fate)) v = s.sim.u.vessels[0];
  }
  assert.ok(v);
  for (const t of ['get_status', 'get_parts', 'get_environment'])
    assert.doesNotMatch(s.call(t, { vessel: v.id }).text, /fate|shutdown|jammed|leak|FAULT/);
  const r = ok(s, 'simulate', { steps: [{ tool: 'advance', args: { seconds: 40 * DAY, stop_on: 'none' } }] });
  assert.doesNotMatch(JSON.stringify(r), /anomaly/);
});

test('an engine failure mid-burn is announced, and an engineer can repair it', () => {
  const s = real(1, { failures: true }),
    v = put(s, 'c', [...crewed, { id: 't', part: 'tank-l-4000', on: 'pod' }, { id: 'e', part: 'eng-zephyr', on: 't' }], {
      crew: ['Ada', 'Bex'],
    });
  const e = v.parts.find((p) => p.id === 'e')!;
  e.on = true;
  e.fate = { fault: 'shutdown', burn: 5 };
  ok(s, 'set_controls', { attitude: 'prograde', throttle: 1 });
  const r = ok(s, 'advance', { seconds: 60 });
  assert.equal(r.reason, 'event: anomaly');
  assert.match(ok(s, 'get_status').faults[0], /shutdown/);
  assert.equal(ok(s, 'evaluate', { expression: 'max_thrust' }).value, 0);
  ok(s, 'set_controls', { throttle: 0 });
  assert.match(ok(s, 'crew', { action: 'repair', name: 'Bex', to_part: 'e' }).result[0], /repaired/);
  assert.ok(ok(s, 'evaluate', { expression: 'max_thrust' }).value > 2e5);
});

test('winds are repeatable, layered and vary with time', () => {
  const s = real(),
    b = s.sim.u.sys.bodies.tellus,
    sp = (h: number, t: number): number => Math.hypot(wind(1, b, h, t).east, wind(1, b, h, t).north);
  let jet = 0,
    low = 0,
    top = 0;
  const seen = new Set<number>();
  for (let i = 0; i < 200; i++) {
    jet += sp(11000, i * 5000);
    low += sp(500, i * 5000);
    top = Math.max(top, sp(69999, i * 5000));
    seen.add(Math.round(sp(11000, i * 5000)));
  }
  assert.ok(jet > 3 * low && top < 1 && seen.size > 15);
  assert.deepEqual(wind(1, b, 9000, 777), wind(1, b, 9000, 777));
});

test('supplies run down at the stated rate, warn, and starve only after two days', () => {
  const s = real(1, { lifeSupport: true }),
    v = put(s, 'c', crewed, { crew: ['Ada', 'Bex', 'Cyrus'] });
  s.sim.advance(2 * DAY, { stop: 'none' });
  assert.ok(Math.abs(total(v, 'supplies') - 30) < 0.01);
  const r = ok(s, 'advance', { seconds: 30 * DAY });
  assert.equal(r.reason, 'event: supplies_low');
  assert.ok(Math.abs(s.sim.u.ut - 5 * DAY) < 3700);
  s.sim.advance(2.8 * DAY, { stop: 'none' });
  assert.equal(s.sim.u.crew.Ada.status, 'aboard');
  s.sim.advance(0.4 * DAY, { stop: 'none' });
  assert.equal(s.sim.u.crew.Ada.status, 'lost');
});

test('shelter and orientation cut flare dose; low Tellus orbit is protected', () => {
  const s = real(1, { storms: true });
  s.sim.u.flares = [{ start: 0, end: DAY, level: 4 }];
  const far = { crew: ['Ada'], pe: 3e7, ap: 3e7, phase: 90 };
  const open = put(s, 'a', [...crewed, { id: 't', part: 'tank-l-4000', on: 'pod' }], far),
    base = doseRate(s.sim.u, open);
  if (base === 0) assert.fail('in shadow');
  open.q = qbetween([0, 0, 1], sunDir(s.sim.u, open).map((x) => -x) as [number, number, number]);
  assert.ok(Math.abs(doseRate(s.sim.u, open) / base - 0.5) < 0.01);
  const safe = put(s, 'b', [...crewed, { id: 'h', part: 'shelter', on: 'pod' }], { ...far, crew: ['Bex'] });
  assert.ok(Math.abs(doseRate(s.sim.u, safe) / base - 0.25) < 0.01);
  const low = put(s, 'l', crewed, { crew: ['Cyrus'], phase: 90 });
  assert.ok(doseRate(s.sim.u, low) <= base * 0.081);
  assert.ok(flares(s.sim.u).length > 100);
});

test('commands to a distant probe are queued, run on arrival, and report failure', () => {
  const s = real(1, { comms: true });
  put(
    s,
    'p',
    [
      { id: 'c', part: 'probe-m' },
      { id: 'd', part: 'ant-l', on: 'c', at: 'side' },
      { id: 'r', part: 'rtg', on: 'c', at: 'side' },
    ],
    { body: 'rusk', pe: 2e5, ap: 2e5 },
  );
  s.sim.advance(1, { stop: 'none' });
  ok(s, 'advance', { until: 'link == 1', seconds: 1e5 });
  const r = ok(s, 'set_controls', { attitude: 'normal' });
  assert.equal(r.queued, 'set_controls');
  assert.ok(r.delay_s > 20 && r.delay_s < 130);
  assert.equal(s.sim.u.vessels[0].att, null);
  ok(s, 'stage');
  const e = ok(s, 'advance', { seconds: 300, stop_on: 'none' });
  assert.equal(s.sim.u.vessels[0].att!.mode, 'normal');
  assert.match(e.events.join('\n'), /command_received.*set_controls/);
  assert.match(e.events.join('\n'), /command_failed.*stage FAILED: No stages left/);
  assert.ok(Math.abs(s.sim.u.events.find((x) => x.type === 'command_received')!.ut - r.arrives_ut) < 0.1);
  ok(s, 'advance', { until: 'link == 1', seconds: 1e5 });
  no(s, 'upload_program', { program: { phases: [{ until: 'nonsense > 1' }] } }, /unknown variable/);
});

test('ignitions are limited and throttle has a floor', () => {
  const s = real(1, { engines: true }),
    v = put(s, 'p', [
      { id: 'c', part: 'probe-m' },
      { id: 't', part: 'tank-m-4000', on: 'c' },
      { id: 'e', part: 'eng-lift', on: 't' },
      { id: 'r', part: 'rtg', on: 'c', at: 'side' },
    ]);
  v.parts.find((p) => p.id === 'e')!.on = true;
  ok(s, 'set_controls', { throttle: 0.01 });
  assert.ok(ok(s, 'evaluate', { expression: 'thrust' }).value > 0.33 * 245000);
  for (let i = 0; i < 2; i++) {
    ok(s, 'set_controls', { throttle: 1 });
    s.sim.advance(1, { stop: 'none' });
    ok(s, 'set_controls', { throttle: 0 });
    s.sim.advance(1, { stop: 'none' });
  }
  ok(s, 'set_controls', { throttle: 1 });
  assert.equal(ok(s, 'advance', { seconds: 5 }).reason, 'event: anomaly');
  assert.match(
    ok(s, 'get_parts').parts.find((p: string) => p.startsWith('e:')),
    /no ignitions left/,
  );
});

test('flying sideways at high dynamic pressure breaks a slender rocket, which a careful ascent avoids', () => {
  const fly = (pitch: string): string => {
    const s = real(1, { loads: true });
    ok(s, 'launch', { design: 'Courier' });
    ok(s, 'upload_program', { program: { phases: [{ do: ['stage'], throttle: 1, pitch, heading: 90, until: 'altitude > 20000' }] } });
    return ok(s, 'advance', { seconds: 200 }).events.join('\n');
  };
  assert.match(fly('altitude > 5000 ? 20 : 88'), /structural failure: \d+ kPa at \d+ deg/);
  assert.doesNotMatch(fly('interp(altitude, 1000,87, 20000,60)'), /structural/);
});

test('resources move between docked parts without loss, and impossible moves are refused', () => {
  const s = real(1, {}),
    v = put(s, 'p', [
      { id: 'c', part: 'probe-m' },
      { id: 'a', part: 'tank-m-1000', on: 'c' },
      { id: 'b', part: 'tank-m-2000', on: 'a', fill: 0.25 },
    ]),
    m = total(v, 'methalox');
  assert.equal(ok(s, 'transfer_resource', { resource: 'methalox', from: 'a', to: 'b', amount: 600 }).moved, 600);
  assert.ok(Math.abs(total(s.sim.u.vessels[0], 'methalox') - m) < 1e-9);
  assert.equal(ok(s, 'transfer_resource', { resource: 'methalox', from: 'a', to: 'b' }).moved, 400);
  no(s, 'transfer_resource', { resource: 'methalox', from: 'a', to: 'b' }, /holds no/);
  no(s, 'transfer_resource', { resource: 'supplies', from: 'a', to: 'c' }, /cannot hold/);
});

test('rehearsal runs real physics, changes nothing and is limited', () => {
  const s = new Session({ mission: 'orbit', assist: 'full', realism: 'realistic' });
  ok(s, 'launch', { design: 'Courier' });
  const h = s.sim.hash();
  const r = ok(s, 'simulate', {
    steps: [
      { tool: 'autopilot', args: { mode: 'ascent' } },
      { tool: 'advance', args: { seconds: 2000 } },
    ],
  });
  assert.match(JSON.stringify(r.steps[1].result), /stable orbit/);
  assert.equal(s.sim.hash(), h);
  no(s, 'simulate', { steps: [{ tool: 'finish_mission' }] }, /cannot be rehearsed/);
  for (let i = 0; i < 11; i++) ok(s, 'simulate', { steps: [{ tool: 'get_status' }] });
  no(s, 'simulate', { steps: [{ tool: 'get_status' }] }, /used/);
  assert.equal(s.report().rehearsals, 12);
});

test('polls report who objects and who is still to answer', () => {
  const s = new Session({ mission: 'hop' }),
    a = s.join('a', 'director'),
    b = s.join('b', 'pilot');
  const st = (): any => s.call('go_no_go', { action: 'status' }, a).data;
  s.call('go_no_go', { action: 'call', question: 'Launch?' }, a);
  assert.equal(st().result, 'waiting');
  assert.deepEqual(st().waiting_for, ['b']);
  assert.match(s.call('get_events', {}, b).text, /unread/);
  s.call('go_no_go', { action: 'vote', vote: 'no-go', reason: 'wind' }, b);
  assert.deepEqual(st().no_go, [{ name: 'b', reason: 'wind' }]);
  s.call('go_no_go', { action: 'vote', vote: 'go' }, b);
  assert.equal(st().result, 'GO');
});

test('campaign: locked parts, contract reward and penalty, overheads', () => {
  const s = new Session({ mission: 'campaign', assist: 'full' }),
    m = ok(s, 'contracts', { action: 'list' });
  assert.equal(m.offers.length, 5);
  no(s, 'launch', { design: 'Selene' }, /research/);
  no(s, 'research', { action: 'unlock', id: 'heavy' }, /needs propulsion/);
  const c = m.offers[0];
  ok(s, 'contracts', { action: 'accept', id: c.id });
  const f0 = ok(s, 'contracts', { action: 'list' }).funds;
  ok(s, 'advance', { seconds: (c.days_to_complete + 1) * DAY, stop_on: 'none' });
  const n = ok(s, 'contracts', { action: 'list' });
  assert.ok(Math.abs(f0 - n.funds - c.penalty - 100 * (c.days_to_complete + 1)) < 2, `${f0} ${n.funds} ${c.penalty}`);
  assert.match(n.finished.join(), /failed/);
  const again = new Session({ mission: 'campaign', assist: 'full' });
  assert.deepEqual(
    ok(again, 'contracts', { action: 'list' }).offers.map((x: any) => x.brief),
    m.offers.map((x: any) => x.brief),
  );
});

test('realistic runs replay to the same hashes', () => {
  const r = runReference('luma-lander', 1, mkdtempSync(join(tmpdir(), 'fp-')), 'realistic');
  assert.equal(r.realism, 'realistic');
  assert.ok(replay(r.log!).match);
});

test('images are PNG and leave state alone', () => {
  const s = real(1, {});
  ok(s, 'launch', { design: 'Selene', crew: 3 });
  for (const a of [{ view: 'map' }, { view: 'vessel' }, { view: 'map', focus: 'aurel' }]) {
    const r = s.call('view_image', a);
    assert.ok(r.ok, r.text);
    assert.equal(r.image!.subarray(1, 4).toString(), 'PNG');
  }
  no(s, 'view_image', { view: 'map', focus: 'nowhere' }, /No vessel/);
});

test('striking an asteroid transfers momentum and destroys the impactor', () => {
  const s = new Session({ mission: 'deflection', assist: 'full' }),
    rock = s.sim.u.vessels[0],
    v = put(s, 'k', [
      { id: 'c', part: 'probe-m' },
      { id: 't', part: 'tank-m-4000', on: 'c' },
    ]);
  v.r = rock.r.map((x, i) => x - (rock.v[i]! / Math.hypot(...rock.v)) * 3000) as Vessel['r'];
  v.v = rock.v.map((x) => x * (1 + 500 / Math.hypot(...rock.v))) as Vessel['v'];
  s.sim.touch(v);
  const before = Math.hypot(...rock.v),
    expected = (2 * 4620 * 500) / (160000 + rock.parts[0].res.ore!);
  const r = s.sim.advance(30);
  assert.match(r.events.map((e) => e.type).join(), /impact_delivered/);
  assert.ok(!s.sim.u.vessels.includes(v));
  assert.ok(Math.abs((Math.hypot(...rock.v) - before) / expected - 1) < 0.15, `${Math.hypot(...rock.v) - before} ${expected}`);
});

test('apsis changes that meet the burn point give a circular orbit, not an escape', () => {
  const s = real(1, {});
  put(
    s,
    'p',
    [
      { id: 'c', part: 'probe-m' },
      { id: 't', part: 'tank-m-4000', on: 'c' },
    ],
    { pe: 1e5, ap: 1.2e6 },
  );
  for (const value of [1.2e6, 1.205e6]) {
    const r = ok(s, 'plan_maneuver', { kind: 'set_periapsis', at: 'apoapsis', value, add: false });
    assert.ok(r.dv > 200 && r.dv < 400, String(r.dv));
  }
});

test('a program near a target is not stepped over on a slow distant orbit', () => {
  const s = real(1, {}),
    a = put(
      s,
      'a',
      [
        { id: 'c', part: 'probe-m' },
        { id: 'r', part: 'rtg', on: 'c', at: 'side' },
      ],
      { pe: 1e6, ap: 4e7, phase: 170 },
    ),
    b = put(
      s,
      'b',
      [
        { id: 'c', part: 'probe-m' },
        { id: 'r', part: 'rtg', on: 'c', at: 'side' },
      ],
      { pe: 1e6, ap: 4e7, phase: 170 },
    );
  b.r = [b.r[0] + 3000, b.r[1], b.r[2]];
  b.v = [b.v[0], b.v[1] + 250, b.v[2]];
  b.r = b.r.map((x, i) => x - (i === 1 ? 250 * 20000 : 0)) as Vessel['r'];
  s.sim.touch(b);
  void a;
  ok(s, 'set_target', { vessel: 'a', target: 'b' });
  const near = ok(s, 'get_status', { vessel: 'a' }).target.closest_approach;
  ok(s, 'upload_program', { vessel: 'a', program: { phases: [{ until: `target_distance < ${near.dist * 1.2}` }] } });
  assert.equal(ok(s, 'advance', { vessel: 'a', seconds: 90000 }).reason, 'event: program_done');
});

test('faults of a silent vessel stay unknown until someone is close', () => {
  const s = new Session({ mission: 'dead-bird', assist: 'full' });
  assert.doesNotMatch(s.call('get_parts', { vessel: 'argus' }).text + s.call('get_status', { vessel: 'argus' }).text, /jammed|FAULT|dead"/);
  const a = s.sim.u.vessels[0],
    v = put(s, 'v', crewed, { crew: ['Bex'] });
  v.r = [a.r[0] + 40, a.r[1], a.r[2]];
  v.v = [...a.v];
  s.sim.touch(v);
  assert.match(s.call('get_parts', { vessel: 'argus' }).text, /FAULT: jammed/);
  assert.equal(a.link.ok, false);
  ok(s, 'crew', { action: 'repair', name: 'Bex', to_vessel: 'argus', to_part: 'panel' });
});

const pod: Design['parts'] = [
  { id: 'can', part: 'can-1' },
  { id: 'port', part: 'dock-s', on: 'can', at: 'top' },
  { id: 'sup', part: 'supplies-s', on: 'can' },
];
test('radiation dose and leaks do not depend on how time is split', () => {
  const run = (step: number): { dose: number; fuel: number } => {
    const s = real(3, { storms: true, failures: true });
    s.sim.u.flares = [{ start: 30000, end: 40000, level: 3 }];
    const v = put(s, 'c', pod, { pe: 3e6, ap: 3e6, crew: ['Ada'] }),
      t = put(
        s,
        't',
        [
          { id: 'c', part: 'probe-m' },
          { id: 't', part: 'tank-m-4000', on: 'c' },
        ],
        { pe: 3e6, ap: 3.1e6, phase: 90 },
      );
    for (const p of [...v.parts, ...t.parts]) p.fate = undefined;
    t.parts[1].fate = { fault: 'leak', ut: 20000 };
    while (s.sim.u.ut < 45000) s.sim.advance(Math.min(step, 45000 - s.sim.u.ut), { stop: 'none' } as never);
    return { dose: s.sim.u.crew.Ada.dose!, fuel: t.parts[1].res.methalox! };
  };
  const a = run(45000),
    b = run(100);
  assert.ok(Math.abs(a.dose / b.dose - 1) < 0.08, `${a.dose} ${b.dose}`);
  assert.ok(Math.abs(a.fuel - b.fuel) < 5, `${a.fuel} ${b.fuel}`);
});

test('a failure due on debris does not slow the clock', () => {
  const s = real(1, { failures: true }),
    v = put(s, 'd', [
      { id: 'c', part: 'probe-m' },
      { id: 't', part: 'tank-m-4000', on: 'c' },
    ]);
  v.kind = 'debris';
  v.parts[1].fate = { fault: 'leak', ut: 100 };
  let n = 0;
  s.sim.watch = () => {
    n++;
  };
  s.sim.advance(5000);
  assert.ok(n < 200, String(n));
});

test('forecasts do not reveal failures or flares still to come', () => {
  const s = real(1, { failures: true, storms: true }),
    v = put(
      s,
      'p',
      [
        { id: 'c', part: 'can-1' },
        { id: 'ch', part: 'chute-nose', on: 'c', at: 'top' },
        { id: 'sh', part: 'shield-m', on: 'c' },
      ],
      { pe: 20000, ap: 90000, phase: 180, crew: ['Ada'] },
    );
  for (const p of v.parts) p.fate = undefined;
  const clean = s.call('predict_landing', { vessel: 'p' }).text;
  v.parts[1].fate = { fault: 'jammed', ut: 300 };
  assert.equal(s.call('predict_landing', { vessel: 'p' }).text, clean);
  assert.match(clean, /survive/);
  const far = put(
    s,
    'far',
    [
      { id: 'c', part: 'probe-m' },
      { id: 'a', part: 'ant-s', on: 'c', at: 'side' },
    ],
    { pe: 2.4e8, ap: 2.4e8 },
  );
  void far;
  s.sim.u.flares = [{ start: 90000, end: 95000, level: 4 }];
  assert.equal(ok(s, 'predict_link', { vessel: 'far', duration: 100000 }).windows.length, 1);
});

test('docking does not lend visits, launch dates or cargo to the partner', () => {
  const s = real(1, {}),
    a = put(s, 'old', [
      { id: 'c', part: 'probe-m' },
      { id: 'port', part: 'dock-s', on: 'c', at: 'top' },
    ]),
    b = put(s, 'new', pod, { crew: ['Ada'] });
  a.launched = 0;
  b.launched = 500;
  a.visited.push('luma:landed');
  dock(s.sim, b, 'port', a, 'port');
  undock(s.sim, b, 'port');
  const [x, y] = ['new', 'old'].map((id) => s.sim.find(id)!);
  assert.equal(x.launched, 500);
  assert.equal(y.launched, 0);
  assert.ok(!x.visited.includes('luma:landed') && y.visited.includes('luma:landed'));
  assert.ok(!('luma:landed' in (s.sim.u.crew.Ada.been ?? {})));
  const d = new Session({ mission: 'depot', assist: 'full' }),
    t = put(d, 'tug', [
      { id: 'c', part: 'probe-m' },
      { id: 'port2', part: 'dock-m', on: 'c', at: 'top' },
      { id: 'bulk', part: 'tank-l-8000', on: 'c' },
    ]);
  dock(d.sim, d.sim.find('depot')!, 'port', t, 'port2');
  ok(d, 'advance', { seconds: 60 });
  assert.ok(!('half' in d.sim.u.mission.done));
  ok(d, 'transfer_resource', {
    resource: 'methalox',
    from: d.sim.u.vessels[0].parts.find((p) => p.def === 'tank-l-8000' && p.tag === 'tug')!.id,
    to: d.sim.u.vessels[0].parts.find((p) => p.def === 'tank-l-8000' && p.tag === 'depot')!.id,
    amount: 5000,
  });
  assert.ok('full' in d.sim.u.mission.done);
});

test('waiting on the pad costs no supplies', () => {
  const s = real(1, { lifeSupport: true });
  ok(s, 'launch', { design: { name: 'W', parts: [{ id: 'c', part: 'can-1' }] }, crew: ['Ada'] });
  const v = s.sim.u.vessels[0],
    had = total(v, 'supplies');
  ok(s, 'advance', { seconds: 60000 });
  assert.equal(total(v, 'supplies'), had);
});

test('autostage drops a booster group when its first member burns out', () => {
  const s = real(22, {});
  ok(s, 'launch', { design: 'Selene', crew: ['Ada', 'Bex', 'Cyrus'] });
  const v = s.sim.u.vessels[0],
    b = v.parts.filter((p) => p.cap.solid);
  assert.ok(b.length >= 2);
  ok(s, 'stage', {});
  ok(s, 'set_controls', { throttle: 1, attitude: 'pitch_heading', pitch: 90, heading: 90 });
  ok(s, 'upload_program', { program: { autostage: true, phases: [{ throttle: 1, pitch: 90, heading: 90 }] } });
  b[0].res.solid = 60;
  for (const q of b.slice(1)) q.res.solid = 300;
  const n = v.stages.length;
  s.sim.advance(3, { stop: 'none' });
  assert.equal(v.stages.length, n - 1);
});

test('predict_landing can fly the uploaded program, and rehearsed tables stay readable', () => {
  const s = real(1, {});
  put(
    s,
    'v',
    [
      { id: 'c', part: 'probe-m' },
      { id: 'b', part: 'bat-s', on: 'c', at: 'side' },
      { id: 't', part: 'tank-m-4000', on: 'c' },
      { id: 'e', part: 'eng-loft', on: 't' },
    ],
    { body: 'luma', pe: 20000, ap: 20000 },
  );
  s.sim.u.vessels[0].parts[3].on = true;
  ok(s, 'upload_program', {
    program: {
      phases: [
        { until: 'ut > 500' },
        { attitude: 'retrograde', until: 'pointing_error < 2' },
        { throttle: 1, until: 'periapsis < -30000' },
        { throttle: 0 },
      ],
    },
  });
  assert.match(ok(s, 'predict_landing', {}).result, /stays in space/);
  assert.match(ok(s, 'predict_landing', { with_program: true }).result, /destroyed|landed/);
  const r = ok(s, 'simulate', { steps: [{ tool: 'advance', args: { seconds: 400, samples: 60, stop_on: 'none' } }] }).steps[0].result;
  assert.equal(typeof r, 'object');
  assert.ok(r.samples.length > 10 && r.samples.length < 35);
});

test('a burn costs one ignition however often the caller looks', () => {
  for (const step of [60, 20, 10, 5]) {
    const s = real(1, { engines: true });
    ok(s, 'launch', { design: 'Pathfinder', crew: ['Ada'] });
    ok(s, 'stage');
    ok(s, 'set_controls', { throttle: 1, attitude: 'pitch_heading', pitch: 88, heading: 90 });
    for (let t = 0; t < 60; t += step) ok(s, 'advance', { seconds: step, stop_on: 'none' });
    assert.equal(s.sim.find('v1')!.parts.find((p) => p.id === 'eng1')!.starts, 1, `step ${step}`);
  }
});

test('luck follows the design, not the names in it, and differs between missions', () => {
  const run = (names: (s: string) => string, mission = 'sandbox'): string[] => {
    const s = new Session({ mission, assist: 'full', seed: 3, realism: 'realistic' }),
      parts = Array.from({ length: 24 }, (_, i) => ({
        id: names(`p${i}`),
        part: 'solar-s',
        on: names('core'),
        at: 'side' as const,
        angle: i * 15,
      }));
    ok(s, 'launch', { design: { name: 'X', parts: [{ id: names('core'), part: 'probe-m' }, ...parts] } });
    return s.sim.u.vessels.at(-1)!.parts.map((p) => JSON.stringify(p.fate ?? null));
  };
  const a = run((x) => x);
  assert.ok(a.some((x) => x !== 'null'));
  assert.deepEqual(
    a,
    run((x) => 'other-' + x),
  );
  assert.notDeepEqual(
    a,
    run((x) => x, 'orbit'),
  );
});

test('a vessel whose only core has failed refuses commands except a reset; a spare core keeps it alive', () => {
  for (const spare of [false, true]) {
    const s = real(1, { failures: true }),
      v = put(s, 'p', [{ id: 'c', part: 'probe-m' }, ...(spare ? [{ id: 'd', part: 'probe-s', on: 'c' }] : [])]);
    v.parts[0].fault = 'dead';
    const r = s.call('set_controls', { attitude: 'prograde' });
    assert.equal(r.ok, spare, r.text);
    if (!spare) {
      assert.match(r.text, /probe core .* has failed/);
      assert.ok(s.call('part_action', { action: 'reset', part: 'c' }).ok);
    }
  }
});

test('a program turns to a node and waits for its own attitude', () => {
  const s = real(1, {}),
    v = put(s, 'p', [
      { id: 'c', part: 'probe-m' },
      { id: 'w', part: 'wheel-m', on: 'c' },
      { id: 'r', part: 'rtg', on: 'c', at: 'side' },
    ]);
  ok(s, 'add_node', { ut: 4000, prograde: 0, normal: 100, radial: 0 });
  ok(s, 'upload_program', { program: { phases: [{ attitude: 'node', until: 'pointing_error < 1' }, { attitude: 'hold' }] } });
  ok(s, 'advance', { seconds: 1 });
  assert.equal(v.prog!.phase, 0);
  ok(s, 'advance', { seconds: 200, stop_on: 'none' });
  assert.equal(v.prog!.phase, 1);
  assert.ok(Math.abs(s.call('get_status', {}).data!['attitude' as never]['pitch']) < 3);
});

test('throttles that dither around zero are flagged when ignitions are limited', () => {
  const s = real(1, { engines: true }),
    go = (throttle: string | number): any => ok(s, 'upload_program', { program: { phases: [{ name: 'final', throttle }] } });
  ok(s, 'launch', { design: 'Courier' });
  assert.match(go('clamp((gravity-vertical_speed)/9,0,1)').warnings[0], /final.*uses an ignition/);
  assert.equal(go('clamp((gravity-vertical_speed)/9,0.01,1)').warnings, undefined);
  assert.equal(go(0).warnings, undefined);
});

test('an objective that needs everyone alive is declared out of reach after a loss', () => {
  const s = new Session({ mission: 'crew-orbit', assist: 'full' });
  ok(s, 'launch', { design: 'Pathfinder', crew: ['Ada'] });
  s.sim.u.crew.Ada.status = 'lost';
  const e = ok(s, 'advance', { seconds: 8000 }).events.join('\n');
  assert.match(e, /objective_lost: .*Ada was lost/);
  assert.match(ok(s, 'get_briefing').objectives.find((o: { id: string }) => o.id === 'home').out_of_reach, /Ada/);
  assert.doesNotMatch(ok(s, 'advance', { seconds: 8000 }).events.join('\n'), /objective_lost/);
});

test('200 random dockings keep ids, crew, history and stores', () => {
  let x = 12345;
  const r = (n: number): number => (x = (x * 48271) % 2147483647) % n;
  const s = real(1, {}),
    names = ['a', 'b', 'c', 'd'];
  for (const [i, n] of names.entries()) {
    const v = put(
      s,
      n,
      [
        { id: 'pod', part: 'can-1' },
        { id: 'top', part: 'dock-m', on: 'pod', at: 'top' },
        { id: 'tank', part: 'tank-m-1000', on: 'pod', fill: 0.1 * (i + 1) },
        { id: 'low', part: 'dock-m', on: 'tank' },
      ],
      { crew: [['Ada', 'Bex', 'Cyrus', 'Dova'][i]] },
    );
    v.launched = i * 100;
    v.visited.push(`mark:${n}`);
  }
  const look = (): string =>
    JSON.stringify(
      names.map((n) => {
        const v = s.sim.find(n)!;
        return [
          v.id,
          v.launched,
          v.visited.filter((q) => q.startsWith('mark')),
          v.parts.map((p) => p.id).sort(),
          v.parts.flatMap((p) => p.crew),
          total(v, 'methalox').toFixed(6),
        ];
      }),
    );
  const first = look();
  for (let i = 0; i < 200; i++) {
    const free = s.sim.u.vessels.flatMap((v) =>
      v.parts.filter((p) => p.def === 'dock-m' && !p.dock && !v.parts.some((q) => q.dock?.other === p.id)).map((p) => [v, p.id] as const),
    );
    const joined = s.sim.u.vessels.flatMap((v) => v.parts.filter((p) => p.dock).map((p) => [v, p.id] as const));
    if (joined.length && (r(2) || s.sim.u.vessels.length < 2)) {
      const [v, p] = joined[r(joined.length)];
      undock(s.sim, v, p);
    } else {
      const [a, p] = free[r(free.length)],
        others = free.filter(([v]) => v !== a);
      if (others.length) dock(s.sim, a, p, ...(others[r(others.length)] as [Vessel, string]));
    }
  }
  for (let v; (v = s.sim.u.vessels.find((q) => q.parts.some((p) => p.dock)));) undock(s.sim, v, v.parts.find((p) => p.dock)!.id);
  assert.equal(look(), first);
});

test('split and unsplit flights end identically and report each event once', () => {
  for (const [id, mode] of [
    ['orbit', 'realistic'],
    ['resupply', 'classic'],
    ['docking', 'classic'],
  ] as const) {
    const log = referenceLog(id, mode);
    for (const piece of [37, 'random'] as const)
      assert.deepEqual(compareSplit(log, piece), { same: true, at: null, events: true }, `${id} ${piece}`);
  }
});

test('calls that change nothing leave the flight as it was', () => {
  const fly = (noise: boolean): string => {
    const s = real(4, { failures: true, lifeSupport: true, storms: true });
    put(s, 'p', crewed, { crew: ['Ada'] });
    for (let i = 0; i < 30; i++) {
      ok(s, 'advance', { seconds: 777, stop_on: 'none' });
      if (!noise) continue;
      for (const [t, a] of [
        ['get_status', {}],
        ['post_message', { text: 'hello' }],
        ['crew', { action: 'roster' }],
        ['science', { action: 'list' }],
        ['set_controls', { vessel: 'nobody', throttle: 1 }],
        ['stage', {}],
        ['simulate', { steps: [{ tool: 'advance', args: { seconds: 100 } }] }],
      ] as const)
        s.call(t, a);
    }
    return s.sim.hash();
  };
  assert.equal(fly(true), fly(false));
});

test('the state hash covers the star system, and old logs are refused', () => {
  const a = real(1, {}),
    h = a.sim.hash(),
    u = structuredClone(a.sim.u);
  u.sys.bodies.luma.mu *= 1.1;
  assert.notEqual(new Sim(u).hash(), h);
  const f = join(mkdtempSync(join(tmpdir(), 'fp-')), 'old.jsonl');
  writeFileSync(f, JSON.stringify({ header: true, version: 1, mission: 'hop' }));
  assert.throws(() => replay(f), /version 1.*version 2/);
});
