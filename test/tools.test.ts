import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { REFERENCE, runReference } from '../src/eval/reference.ts';
import { MISSIONS } from '../src/missions/library.ts';
import { placeInOrbit } from '../src/missions/setup.ts';
import { replay } from '../src/server/replay.ts';
import { Session } from '../src/server/session.ts';

const ok = (s: Session, t: string, a: unknown = {}): any => {
  const r = s.call(t, a);
  assert.ok(r.ok, `${t}: ${r.text}`);
  return r.data;
};
const no = (s: Session, t: string, a: unknown, re: RegExp): void => {
  const h = s.sim.hash(),
    r = s.call(t, a);
  assert.equal(r.ok, false, t);
  assert.match(r.text, re);
  assert.equal(s.sim.hash(), h, `${t} changed state`);
};

test('every mission is solved by a scripted run using public tools', () => {
  assert.deepEqual(
    Object.keys(REFERENCE).sort(),
    MISSIONS.map((m) => m.id)
      .filter((i) => i !== 'sandbox')
      .sort(),
  );
  for (const id of Object.keys(REFERENCE)) {
    const r = runReference(id);
    assert.equal(r.error, null, id);
    assert.ok(
      r.objectives.every((o) => o.done),
      id,
    );
    assert.ok(r.score > 85 && r.score <= 100, `${id} ${r.score}`);
  }
});

test('identical calls give identical state, and a log replays to the same hashes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-')),
    a = runReference('docking', 2, dir),
    b = runReference('docking', 2);
  assert.equal(a.log === null, false);
  const r = replay(a.log!);
  assert.ok(r.match);
  assert.ok(r.calls > 15);
  assert.equal(a.score, b.score);
  const lines = readFileSync(a.log!, 'utf8').trim().split('\n'),
    i = lines.findIndex((l) => l.includes('"tool":"autopilot"'));
  lines[i] = lines[i].replace('"mode":"ascent"', '"mode":"ascent","inclination":3');
  const bad = join(dir, 'bad.jsonl');
  writeFileSync(bad, lines.slice(0, i + 2).join('\n'));
  assert.equal(replay(bad).match, false);
});

test('failed calls explain themselves and leave state unchanged', () => {
  const s = new Session({ mission: 'orbit', assist: 'manual' });
  no(s, 'launch', { design: 'Nope' }, /Available:.*Courier/);
  no(s, 'nonsense', {}, /Unknown tool/);
  no(s, 'set_controls', { throttle: 2 }, /No vessel|throttle/);
  no(s, 'launch', { design: { name: 'x', parts: [{ id: 'a', part: 'zzz' }] } }, /unknown part/);
  const { vessel } = ok(s, 'launch', { design: 'Courier' });
  no(s, 'set_controls', { vessel, throttle: 2 }, /throttle/);
  no(s, 'set_controls', { vessel, thrust: 1 }, /thrust.*Accepted|Unrecognized/i);
  no(
    s,
    'upload_program',
    { vessel, program: { phases: [{ throttle: 'altitud > 3' }, { attitude: 'sideways' }] } },
    /altitud[\s\S]*sideways/,
  );
  no(s, 'advance', { vessel, until: 'foo > 1' }, /Unknown variable 'foo'/);
  no(s, 'launch', { design: 'Courier' }, /pad is occupied/);
  no(s, 'recover_vessel', { vessel: 'v9' }, /No vessel/);
  assert.equal(s.errors, 10);
});

test('assist levels gate planners and autopilots', () => {
  for (const [assist, planner, pilot] of [
    ['manual', false, false],
    ['standard', true, false],
    ['full', true, true],
  ] as const) {
    const s = new Session({ mission: 'sandbox', assist });
    placeInOrbit(s.sim, { name: 'P', parts: [{ id: 'c', part: 'probe-m' }] }, { body: 'tellus', pe: 1e5, ap: 1e5, id: 'p' });
    assert.equal(s.call('plan_maneuver', { kind: 'circularize', at: 'apoapsis' }).ok, planner);
    assert.equal(s.call('autopilot', { mode: 'land' }).ok, pilot);
  }
});

test('budget limits launches and recovery refunds', () => {
  const s = new Session({ mission: 'hop' });
  no(s, 'launch', { design: 'Selene' }, /funds remain/);
  const a = ok(s, 'launch', { design: 'Hopper' });
  ok(s, 'recover_vessel', { vessel: a.vessel });
  assert.ok(ok(s, 'get_briefing').budget_left > 12000 - 0.03 * a.cost);
});

test('a probe behind a moon refuses commands while its program runs on, and a relay restores contact', () => {
  const s = new Session({ mission: 'sandbox' }),
    u = s.sim.u,
    probe = {
      name: 'Far',
      parts: [
        { id: 'c', part: 'probe-m' },
        { id: 'a', part: 'ant-s', on: 'c' as const, at: 'side' as const },
        { id: 'r', part: 'rtg', on: 'c', at: 'side' as const, angle: 90 },
      ],
    };
  const m = u.sys.bodies.luma.orbit!,
    angle = ((m.lan + m.argp + m.m0) * 180) / Math.PI;
  placeInOrbit(s.sim, probe, { body: 'luma', pe: 30e3, ap: 30e3, lan: angle, id: 'far' });
  s.sim.advance(1, { stop: 'none' });
  no(s, 'set_controls', { vessel: 'far', attitude: 'prograde' }, /NO SIGNAL/);
  s.sim.commit();
  s.sim.u.vessels[0].prog = {
    src: { phases: [{ attitude: 'normal', until: 'phase_time > 20' }] },
    phase: 0,
    tPhase: -1,
    fired: [],
    vars: {},
    done: false,
  };
  s.sim.advance(60);
  assert.equal(s.sim.u.vessels[0].prog!.done, true);
  // High above the pole the relay sees both the probe and Tellus.
  const relay = placeInOrbit(
    s.sim,
    {
      name: 'Relay',
      parts: [
        { id: 'c', part: 'probe-m' },
        { id: 'd', part: 'relay-s', on: 'c', at: 'side' },
        { id: 'r', part: 'rtg', on: 'c', at: 'side', angle: 90 },
      ],
    },
    { body: 'luma', pe: 1.2e6, ap: 1.2e6, inc: 90, lan: angle, phase: 40, id: 'rel' },
  );
  s.sim.advance(1, { stop: 'none' });
  assert.match(s.sim.u.vessels[0].link.via, /relay Relay/);
  assert.equal(relay.link.via, 'direct');
  ok(s, 'set_controls', { vessel: 'far', attitude: 'prograde' });
});

test('link forecast matches the contact actually experienced', () => {
  const s = new Session({ mission: 'sandbox' }),
    rtg = [
      { id: 'c', part: 'probe-m' },
      { id: 'r', part: 'rtg', on: 'c', at: 'side' as const },
    ];
  placeInOrbit(s.sim, { name: 'Low', parts: rtg }, { body: 'luma', pe: 40e3, ap: 40e3, id: 'low' });
  const f = ok(s, 'predict_link', { vessel: 'low', duration: 9000 }),
    h = s.sim.hash();
  assert.ok(f.windows.length >= 3 && f.contact_fraction > 0.4 && f.contact_fraction < 0.8);
  assert.equal(s.sim.hash(), h);
  for (let i = 0; i < 90; i++) {
    s.sim.advance(100, { stop: 'none' });
    const t = s.sim.u.ut,
      edge = f.windows.some((w: any) => Math.abs(w.from - t) < 40 || Math.abs(w.to - t) < 40);
    if (!edge)
      assert.equal(
        s.sim.u.vessels[0].link.ok,
        f.windows.some((w: any) => t >= w.from && t <= w.to),
        `t ${t}`,
      );
  }
});

test('landing rehearsal matches the flown entry', () => {
  const s = new Session({ mission: 'sandbox' });
  placeInOrbit(
    s.sim,
    {
      name: 'Cap',
      parts: [
        { id: 'pod', part: 'pod-1' },
        { id: 'chute', part: 'chute-nose', on: 'pod', at: 'top' },
        { id: 'sh', part: 'shield-m', on: 'pod' },
        { id: 'sep', part: 'dec-m', on: 'sh' },
        { id: 't', part: 'tank-m-500', on: 'sep' },
      ],
    },
    { body: 'tellus', pe: 30e3, ap: 90e3, phase: 185, crew: ['Ada'], id: 'p' },
  );
  const p = ok(s, 'predict_landing');
  ok(s, 'part_action', { action: 'separate', part: 'sep' });
  ok(s, 'set_controls', { attitude: 'surface_retrograde' });
  ok(s, 'part_action', { action: 'chutes' });
  ok(s, 'advance', { until: 'landed == 1', seconds: 9000, stop_on: 'failures' });
  const at = ok(s, 'get_status').position;
  assert.ok(Math.abs(at.longitude - p.longitude) < 0.05, `${at.longitude} ${p.longitude}`);
});

test('team members are told about unread messages', () => {
  const s = new Session({ mission: 'hop' }),
    a = s.join('a', 'director'),
    b = s.join('b', 'pilot');
  s.call('post_message', { text: 'x' }, a);
  assert.doesNotMatch(s.call('get_events', {}, a).text, /unread/);
  assert.match(s.call('get_events', {}, b).text, /1 unread/);
  assert.doesNotMatch(s.call('read_messages', {}, b).text, /unread/);
});

test('a released payload is reported with its own delta-v', () => {
  const s = new Session({ mission: 'sandbox' }),
    r = ok(s, 'check_design', {
      design: {
        name: 'Two',
        parts: [
          { id: 'relay', part: 'probe-s' },
          { id: 'd', part: 'dec-s', on: 'relay' },
          { id: 'core', part: 'probe-s', on: 'd' },
          { id: 't', part: 'tank-s-500', on: 'core' },
          { id: 'e', part: 'eng-spark', on: 't' },
        ],
        stages: [['d'], ['e']],
      },
    });
  assert.equal(r.payloads.length, 1);
  assert.ok(r.payloads[0].dvVac > 3000);
});

test('science repeats are worth less, and sent data is not paid twice', () => {
  const s = new Session({ mission: 'sandbox' });
  placeInOrbit(
    s.sim,
    {
      name: 'Sci',
      parts: [
        { id: 'c', part: 'probe-m' },
        { id: 't', part: 'thermometer', on: 'c', at: 'side' },
        { id: 'b', part: 'bat-s', on: 'c', at: 'side' },
      ],
    },
    { body: 'tellus', pe: 1e5, ap: 1e5, id: 'p' },
  );
  s.sim.advance(1);
  const gain = (): number => {
    const a = s.sim.u.science.total;
    ok(s, 'science', { action: 'run' });
    ok(s, 'science', { action: 'transmit' });
    return s.sim.u.science.total - a;
  };
  const first = gain(),
    second = gain();
  assert.ok(first > 3 && second > 0 && second < first * 0.2);
});

test('docking merges resources and crew access; undocking restores both vessels and their ids', () => {
  const s = new Session({ mission: 'sandbox', assist: 'full' }),
    mk = (name: string, crew: string[], id: string, phase: number): void => {
      placeInOrbit(
        s.sim,
        {
          name,
          parts: [
            { id: 'pod', part: 'pod-1' },
            { id: 'port', part: 'dock-m', on: 'pod', at: 'top' },
            { id: 'tank', part: 'mono-m', on: 'pod' },
            { id: 'rcs', part: 'rcs-quad', on: 'tank', at: 'side', count: 4 },
          ],
          stages: [],
        },
        { body: 'tellus', pe: 1e5, ap: 1e5, phase, crew, id },
      );
    };
  mk('A', ['Ada'], 'a', 0);
  mk('B', [], 'b', 0.005);
  ok(s, 'set_target', { vessel: 'a', target: 'b', port: 'port' });
  ok(s, 'autopilot', { vessel: 'a', mode: 'dock' });
  const r = ok(s, 'advance', { vessel: 'a', seconds: 3000 });
  assert.equal(r.reason, 'event: docked', r.events.join());
  assert.equal(s.sim.u.vessels.length, 1);
  const m = s.sim.u.vessels[0],
    other = m.parts.find((p) => p.def === 'pod-1' && !p.crew.length)!;
  ok(s, 'crew', { vessel: m.id, action: 'transfer', name: 'Ada', to_part: other.id });
  ok(s, 'part_action', { vessel: m.id, action: 'undock' });
  assert.deepEqual(s.sim.u.vessels.map((v) => `${v.id}${v.name}`).sort(), ['aA', 'bB']);
  const b = s.sim.u.vessels.find((v) => v.id === 'b')!;
  assert.ok(b.parts.some((p) => p.crew.includes('Ada')));
  assert.equal(s.sim.u.crew.Ada.vessel, 'b');
  assert.equal(b.parts.length, 7);
  ok(s, 'advance', { seconds: 120, stop_on: 'none' });
  assert.equal(s.sim.u.vessels.length, 2, 'must not re-dock at once');
});

test('the docking program printed in the guide docks two vessels', () => {
  const s = new Session({ mission: 'sandbox', assist: 'manual' }),
    text = s.call('get_guide', { topic: 'docking' }).text,
    program = JSON.parse(/\{"phases".*\}\]\}/.exec(text)![0]);
  const mk = (id: string, phase: number, crew: string[]): void => {
    placeInOrbit(
      s.sim,
      {
        name: id,
        parts: [
          { id: 'pod', part: 'pod-1' },
          { id: 'port', part: 'dock-m', on: 'pod', at: 'top' },
          { id: 'tank', part: 'mono-m', on: 'pod' },
          { id: 'rcs', part: 'rcs-quad', on: 'tank', at: 'side', count: 4 },
        ],
        stages: [],
      },
      { body: 'tellus', pe: 1e5, ap: 1e5, phase, crew, id },
    );
  };
  mk('a', 0, ['Ada']);
  mk('b', 0.006, []);
  s.sim.u.vessels[1].q = s.sim.u.vessels[0].q.map((x) => x) as [number, number, number, number];
  const p = s.sim.u.vessels[1],
    [x, y, z, w] = p.q;
  p.q = [w, z, -y, -x]; // turned to face the chaser
  ok(s, 'set_target', { vessel: 'a', target: 'b', port: 'port' });
  ok(s, 'upload_program', { vessel: 'a', program });
  const r = ok(s, 'advance', { vessel: 'a', seconds: 2000 });
  assert.equal(r.reason, 'event: docked', JSON.stringify(r));
});

test('drills and a refinery make propellant; a rover drives to its goal', () => {
  const s = new Session({ mission: 'sandbox', assist: 'full' }),
    parts = [
      { id: 'c', part: 'probe-m' },
      { id: 't', part: 'tank-m-500', on: 'c', fill: 0 },
      { id: 'o', part: 'ore-tank', on: 't' },
      { id: 'r', part: 'refinery', on: 'o' },
      { id: 'd', part: 'drill', on: 'o', at: 'side' as const },
      { id: 'g', part: 'rtg', on: 'o', at: 'side' as const, count: 8, angle: 20 },
      { id: 'b', part: 'bat-m', on: 'r' },
      { id: 'w', part: 'wheel-rover', on: 'b', at: 'side' as const, count: 4 },
    ];
  const { vessel } = ok(s, 'launch', { design: { name: 'Rig', parts, stages: [] } });
  s.sim.u.vessels[0].launched = 0;
  ok(s, 'part_action', { vessel, action: 'activate', part: 'd' });
  ok(s, 'part_action', { vessel, action: 'activate', part: 'r' });
  ok(s, 'advance', { seconds: 1500, stop_on: 'none' });
  assert.ok(ok(s, 'evaluate', { expression: 'methalox', vessel }).value > 3);
  ok(s, 'part_action', { vessel, action: 'shutdown', part: 'd' });
  ok(s, 'part_action', { vessel, action: 'shutdown', part: 'r' });
  ok(s, 'advance', { seconds: 2000, stop_on: 'none' });
  ok(s, 'drive', { vessel, latitude: 0.02, longitude: 0.3 });
  const r = ok(s, 'advance', { seconds: 5000 });
  assert.equal(r.reason, 'event: drive_stopped');
  const p = ok(s, 'get_status', { vessel }).position;
  assert.ok(Math.abs(p.longitude - 0.3) < 0.001, JSON.stringify(p));
});

test('checkpoints restore the sandbox exactly and are refused in missions', () => {
  const s = new Session({ mission: 'sandbox', assist: 'full' });
  ok(s, 'launch', { design: 'Courier' });
  ok(s, 'save_checkpoint');
  const h = s.sim.hash();
  ok(s, 'autopilot', { mode: 'ascent' });
  ok(s, 'advance', { seconds: 100 });
  const after = s.sim.hash();
  ok(s, 'load_checkpoint');
  assert.equal(s.sim.hash(), h);
  ok(s, 'autopilot', { mode: 'ascent' });
  ok(s, 'advance', { seconds: 100 });
  assert.equal(s.sim.hash(), after);
  no(new Session({ mission: 'hop' }), 'save_checkpoint', {}, /sandbox/);
});

test('losing crew costs points and a finished mission is frozen', () => {
  const s = new Session({ mission: 'hop' });
  ok(s, 'launch', { design: 'Hopper' });
  ok(s, 'set_controls', { attitude: 'up' });
  ok(s, 'stage');
  ok(s, 'advance', { seconds: 3000, stop_on: 'none' });
  const r = ok(s, 'finish_mission');
  assert.deepEqual(r.crewLost, ['Ada']);
  assert.equal(r.score, 14);
  no(s, 'advance', { seconds: 1 }, /finished/);
});

test('a refused start_mission on a locked session does not break replay', () => {
  const s = new Session({ mission: 'orbit', assist: 'full', logDir: mkdtempSync(join(tmpdir(), 'fp-')) });
  s.locked = true;
  ok(s, 'launch', { design: 'Courier' });
  ok(s, 'autopilot', { mode: 'ascent' });
  ok(s, 'advance', { seconds: 3000 });
  ok(s, 'advance', { seconds: 777 });
  no(s, 'start_mission', { mission: 'hop' }, /locked/);
  ok(s, 'advance', { seconds: 777 });
  no(s, 'add_node', { ut: 1 }, /past/);
  ok(s, 'advance', { seconds: 5000 });
  assert.ok(replay(s.logFile!).match);
});

test('a burn armed before an SOI change is aimed on the new orbit', () => {
  const s = new Session({ mission: 'sandbox', assist: 'standard' });
  placeInOrbit(
    s.sim,
    {
      name: 'P',
      parts: [
        { id: 'c', part: 'probe-m' },
        { id: 't', part: 'tank-m-4000', on: 'c' },
        { id: 'e', part: 'eng-loft', on: 't' },
        { id: 'r', part: 'rtg', on: 'c', at: 'side', count: 2 },
      ],
    },
    { body: 'tellus', pe: 9e4, ap: 9e4, id: 'p' },
  );
  s.sim.u.vessels[0].parts.find((p) => p.id === 'e')!.on = true;
  ok(s, 'plan_transfer', { target: 'luma', periapsis: 40000 });
  ok(s, 'execute_node');
  ok(s, 'advance', { seconds: 1e6 });
  ok(s, 'optimize_node', { body: 'luma', periapsis: 40000, start_ut: s.sim.u.ut + 2000 });
  ok(s, 'execute_node');
  ok(s, 'advance', { seconds: 1e6 });
  const t = ok(s, 'get_trajectory').trajectory.find((x: any) => x.body === 'luma');
  ok(s, 'add_node', { ut: t.periapsis_ut, prograde: -(t.speed_at_periapsis - Math.sqrt(7.05e10 / 248e3)) });
  ok(s, 'execute_node');
  for (let i = 0; i < 6 && s.sim.u.vessels[0].ap; i++) ok(s, 'advance', { seconds: 1e6 });
  const o = ok(s, 'get_status');
  assert.equal(o.body, 'luma');
  assert.ok(o.orbit.eccentricity < 0.05, JSON.stringify(o.orbit));
});

test('objectives cannot be met by pad recovery, look-alike parts or earlier science', () => {
  const s = new Session({ mission: 'hop' });
  const a = ok(s, 'launch', { design: 'Hopper' });
  ok(s, 'recover_vessel', { vessel: a.vessel });
  ok(s, 'launch', { design: 'Hopper' });
  ok(s, 'set_controls', { attitude: 'up' });
  ok(s, 'stage');
  ok(s, 'advance', { until: 'altitude > 21000', seconds: 200 });
  assert.deepEqual(
    s.report().objectives.map((o) => o.done),
    [true, false],
  );
  const d = new Session({ mission: 'docking' });
  ok(d, 'launch', { design: { name: 'Trick', parts: [{ id: 'hub', part: 'pod-1' }] }, crew: 1 });
  ok(d, 'advance', { seconds: 2 });
  assert.ok(d.report().objectives.every((o) => !o.done));
  no(d, 'launch', { design: 'Selene', crew: ['Bex', 'Bex'] }, /pad|once/);
});

test('programs with malformed structure are rejected with reasons', () => {
  const s = new Session({ mission: 'orbit', assist: 'manual' });
  ok(s, 'launch', { design: 'Courier' });
  for (const [p, re] of [
    [{ phases: [null] }, /must be an object/],
    [{ phases: [{}], triggers: {} }, /array/],
    [{ phases: [{}], autoStage: true }, /autoStage/],
    [{ phases: [{ do: ['set:throttle=1'] }] }, /built-in/],
    [{ phases: [{ do: ['execute_node'] }] }, /standard/],
  ] as const)
    no(s, 'upload_program', { program: p }, re);
});
