import { spin, surfaceHeight, toInertial } from '../src/core/bodies.ts';
import { cross, norm, qbetween, scale } from '../src/core/vec.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missionOf } from '../src/missions/registry.ts';
import { placeInOrbit } from '../src/missions/setup.ts';
import { FAMILIES, forget, prepare } from '../src/scenarios/engine.ts';
import { SLACK } from '../src/scenarios/types.ts';
import { normalised, track } from '../src/missions/score.ts';
import { replay } from '../src/server/replay.ts';
import { Session, type SessionOptions } from '../src/server/session.ts';
import { stateView } from '../src/server/views.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ok = (s: Session, t: string, a: unknown = {}): any => {
  const r = s.call(t, a);
  assert.ok(r.ok, `${t}: ${r.text}`);
  return r.data;
};
const open = (mission: string, o: SessionOptions = {}): Session =>
  new Session({ mission, assist: 'full', realism: 'realistic', seed: 1, level: 3, ...o });

test('the same identity gives the same scenario; pressure rises with level', () => {
  for (const f of Object.keys(FAMILIES)) {
    const a = open(f).sim.hash();
    forget();
    assert.equal(open(f).sim.hash(), a, f);
    assert.notEqual(open(f, { seed: 2 }).sim.hash(), a, f);
  }
  assert.ok(SLACK.every((x, i) => i === 0 || x < SLACK[i - 1]) && SLACK.at(-1)! >= 1);
});

test('scores run from nothing over the reference to the bound', () => {
  assert.deepEqual(
    [0, 50, 100, 150, 200, 900].map((v) => normalised(v, 100, 200)),
    [0, 30, 60, 80, 100, 100],
  );
  const s = open('castaways', { level: 1 });
  s.sim.u.crew.Ada.status = 'lost';
  s.sim.u.recoveries.push({ ut: 1, vessel: 'x', crew: ['Nova', 'Oslo'], visited: [], launched: 0, been: {}, health: { Nova: 1, Oslo: 1 } });
  assert.equal(s.report().scenario!.value, 2);
  assert.equal(s.report().score, 40);
  s.sim.u.crew.Pia.status = 'lost';
  assert.equal(s.report().score, 40, 'a stranded person counts in the result, not as a penalty');
});

test('a reference solution that fails is refused with a reason and another seed', () => {
  const f = FAMILIES.tanker,
    witness = f.witness;
  forget();
  try {
    f.witness = () => {
      throw new Error('engine fell off');
    };
    assert.throws(
      () => prepare({ family: 'tanker', level: 1, seed: 1, world: 'standard', realism: 'classic' }),
      /engine fell off.*Try seed 2/,
    );
  } finally {
    f.witness = witness;
    forget();
  }
  assert.throws(() => open('orbit'), /has no levels/);
});

test('directives stay secret until they are issued, stop time once, and change the limits', () => {
  const s = open('prospector'),
    before = s.sim.u.mission.budget,
    all = (): string =>
      [
        ...(
          [
            ['get_briefing', {}],
            ['get_environment', {}],
            ['get_events', {}],
            ['get_guide', { topic: 'scoring' }],
            ['list_missions', {}],
          ] as const
        ).map(([t, a]) => s.call(t, a).text),
        JSON.stringify(stateView(s)),
        JSON.stringify(s.report()),
        JSON.stringify(s.sim.u.mission),
      ].join('\n');
  assert.doesNotMatch(all(), /budget-cut|withdrawn/);
  const steps = [
    { tool: 'launch', args: { design: 'Courier' } },
    { tool: 'stage', args: {} },
    { tool: 'advance', args: { seconds: 30 } },
  ];
  assert.doesNotMatch(JSON.stringify(ok(s, 'simulate', { steps })), /directive|withdrawn/i);
  ok(s, 'launch', { design: 'Courier' });
  ok(s, 'set_controls', { throttle: 1, attitude: 'pitch_heading', pitch: 90, heading: 90 });
  ok(s, 'stage');
  const r = ok(s, 'advance', { seconds: 30 });
  assert.match(r.events.join('\n') + s.call('get_events', {}).text, /NEW DIRECTIVE: .*withdrawn/);
  assert.ok(s.sim.u.mission.budget < before);
  assert.match(all(), /withdrawn/);
  ok(s, 'advance', { seconds: 30 });
  assert.equal(s.sim.u.events.filter((e) => e.type === 'directive').length, 1);
});

test('a generated scenario replays from its log', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-')),
    s = open('tanker', { logDir: dir, level: 2, world: 'shifted' });
  ok(s, 'launch', { design: 'Courier' });
  ok(s, 'autopilot', { vessel: 'v1', mode: 'ascent', altitude: 90000 });
  ok(s, 'advance', { seconds: 200 });
  const r = replay(s.logFile!);
  assert.ok(r.match);
  assert.equal(r.finalHash, s.sim.hash());
  assert.deepEqual(r.session.report().scenario, s.report().scenario);
});

test('shifted worlds keep home, move the rest, and the guide follows', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const a = new Session({ mission: 'sandbox', seed, assist: 'full' }),
      b = new Session({ mission: 'sandbox', seed, assist: 'full', world: 'shifted' }),
      [x, y] = [a, b].map((s) => s.sim.u.sys.bodies);
    assert.deepEqual([x.tellus.mu, x.tellus.orbit], [y.tellus.mu, y.tellus.orbit]);
    assert.notEqual(x.luma.mu, y.luma.mu);
    assert.ok(Math.abs(y.luma.mu / x.luma.mu - 1) <= 0.15 && Math.abs(y.luma.orbit!.sma / x.luma.orbit!.sma - 1) <= 0.1);
    ok(b, 'launch', { design: 'Prospector' });
    ok(b, 'autopilot', { mode: 'ascent', altitude: 80000 });
    ok(b, 'advance', { seconds: 3e6 });
    const told = Number(/Luma about (\d+)/.exec(b.call('get_guide', { topic: 'navigation' }).text)![1]),
      found = ok(b, 'plan_transfer', { target: 'luma', periapsis: 30000 }).dv;
    assert.ok(Math.abs(told / found - 1) < 0.05, `seed ${seed}: guide ${told}, planner ${found}`);
  }
});

test('scores without a natural maximum grow by ratio and still separate strong results', () => {
  const at = (v: number): number => normalised(v, 100, 10000, true);
  assert.deepEqual([at(0), at(50), at(100), at(10000), at(1e6)], [0, 30, 60, 100, 100]);
  assert.ok(Math.abs(at(1000) - 80) < 1e-9);
  assert.equal(normalised(3, 2, 4), 80);
});

test('the mass of the asteroid is found by pushing it, not by looking', () => {
  const s = open('shield'),
    ore = s.sim.u.vessels[0].parts[0].res.ore!;
  for (const [t, a] of [
    ['get_status', { vessel: 'bolide' }],
    ['get_parts', { vessel: 'bolide' }],
    ['get_briefing', {}],
  ] as const)
    assert.ok(!s.call(t, a).text.includes(String(Math.round(ore / 1000))), t);
});

test('a coasting vessel points at where its target is now', () => {
  const s = open('tanker'),
    d = s.sim.u.vessels[0],
    b = placeInOrbit(s.sim, { name: 'B', parts: [{ id: 'c', part: 'probe-m' }] }, { id: 'b', body: 'tellus', pe: 1e5, ap: 1e5 });
  b.r = [d.r[0] + 40, d.r[1] + 30, d.r[2] + 20];
  b.v = [...d.v];
  s.sim.touch(b);
  ok(s, 'set_target', { vessel: 'depot', target: 'b' });
  ok(s, 'set_controls', { vessel: 'depot', attitude: 'target' });
  ok(s, 'advance', { seconds: 600 });
  assert.ok(ok(s, 'get_status', { vessel: 'depot' }).attitude.error < 0.5);
});

test('the same person counts once, however often they are flown and recovered', () => {
  const s = open('castaways'),
    u = s.sim.u,
    home = (health: number, ut: number): void =>
      void u.recoveries.push({ ...structuredClone(sample), crew: ['Nova'], health: { Nova: health }, ut } as (typeof u.recoveries)[number]),
    sample = { vessel: 'x', visited: [], launched: 0, been: {} };
  home(0.8, 10);
  const once = s.report().scenario!.value;
  home(1, 20);
  assert.equal(once, 0.8);
  assert.equal(s.report().scenario!.value, once);
  u.crew.Nova.status = 'recovered';
  assert.match(s.call('launch', { design: 'Pathfinder', crew: ['Nova'] }).text, /not available/);
  assert.match(open('convoy').call('launch', { design: 'Courier' }).text, /Nothing can be launched/);
});

test('an asteroid passing a moon is judged by the orbit it returns to, and forecasts assume its mass', () => {
  const s = open('shield'),
    rock = s.sim.u.vessels[0],
    m = missionOf(s.sim.u)!;
  assert.equal(m.measure!.value(s.sim), 0);
  const luma = s.sim.u.sys.bodies.luma;
  rock.body = 'luma';
  rock.r = [luma.soi * 0.9, 0, 0];
  rock.v = [0, 150, 0];
  s.sim.touch(rock);
  assert.ok(m.measure!.value(s.sim) < 1e5);
  const seen = open('shield').rehearsalCopy().sim.u.vessels[0].parts[0].res.ore;
  assert.equal(seen, 130000);
});

test('two vessels cannot stand in the same place', () => {
  const s = open('convoy', { level: 1 }),
    [a, b] = s.sim.u.vessels,
    luma = s.sim.u.sys.bodies.luma,
    drop = (v: typeof a, metres: number): void => {
      const angle = metres / luma.radius,
        spot = norm([Math.cos(angle), Math.sin(angle), 0]),
        dir = toInertial(luma, spot, s.sim.u.ut),
        r = luma.radius + surfaceHeight(luma, spot) + 4;
      Object.assign(v, { r: scale(dir, r), q: qbetween([0, 0, 1], dir), v: cross(spin(luma), scale(dir, r)), att: null, prog: null });
      for (const p of v.parts) if (p.def === 'leg-m') p.dep = 1;
      s.sim.commit();
      s.sim.touch(v);
      ok(s, 'advance', { seconds: 20, vessel: v.id, stop_on: 'none' });
    };
  drop(a, 0);
  assert.ok(a.ground || s.sim.u.vessels.find((v) => v.id === a.id)!.ground);
  drop(
    s.sim.u.vessels.find((v) => v.id === b.id)!,
    1,
  );
  assert.deepEqual(
    s.sim.u.vessels.filter((v) => v.kind === 'craft').map((v) => [v.id, v.ground?.dir, v.r]),
    [],
  );
  assert.match(s.call('get_events', {}).text, /came down on/);
});

test('a crewed ship that runs flat raises the alarm once', () => {
  const s = open('stricken', { realism: 'expert' }),
    v = s.sim.u.vessels[0];
  for (const p of v.parts) {
    if (p.res.ec !== undefined) p.res.ec = 0;
    if (p.def.startsWith('solar')) p.res = { ...p.res };
  }
  v.parts = v.parts.filter((p) => !p.def.startsWith('solar'));
  v.rev++;
  s.sim.touch(v);
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) seen.push(...ok(s, 'advance', { seconds: 300 }).events);
  assert.equal(seen.filter((e) => e.includes('power_out')).length, 1, seen.join('\n'));
});

test('a directive never moves the deadline into the past', () => {
  const s = open('shield', { level: 4 }),
    u = s.sim.u;
  u.mission.deadline = 1000;
  u.flags['docked:bolide'] = 0;
  track(s.sim);
  const m = s.sim.u.mission;
  assert.equal(m.issued?.length, 1);
  assert.equal(m.failed, null);
  assert.equal(m.deadline, 500);
});
