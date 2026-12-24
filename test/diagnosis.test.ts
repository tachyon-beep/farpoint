import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hash01 } from '../src/core/rng.ts';
import { type Cause, CAUSES, causesFor, inflict, isCause, kindOf } from '../src/core/faults.ts';
import { CHANNELS, readAll, TESTS } from '../src/core/instruments.ts';
import type { Vessel, VPart } from '../src/core/types.ts';
import { def, massProps } from '../src/core/vessel.ts';
import { Pilot } from '../src/eval/pilot.ts';
import { forget, prepare } from '../src/scenarios/engine.ts';
import { diagnose, mend, stricken } from '../src/scenarios/stricken.ts';
import { Session, type SessionOptions } from '../src/server/session.ts';
import { TOOLS } from '../src/server/tools/index.ts';
import { stateView } from '../src/server/views.ts';

const ok = (s: Session, t: string, a: unknown = {}): any => {
  const r = s.call(t, a);
  assert.ok(r.ok, `${t}: ${r.text}`);
  return r.data ?? r.text;
};
const ALL = Object.keys(CAUSES) as Cause[];
const SITE: Partial<Record<Cause, string>> = { short_circuit: 'ant', wheel_friction: 'wheel', dead_unit: 'recycler' };
const heron = (s: Session): Vessel => s.sim.u.vessels.find((v) => v.id === 'heron')!;
const part = (s: Session, id: string): VPart => heron(s).parts.find((p) => p.id === id)!;
/** The stricken ship in good order, or with exactly one fault. */
function ship(cause?: Cause, k = 0.5, o: SessionOptions = {}): Session & { at: string } {
  const s = new Session({
    mission: 'stricken',
    assist: 'full',
    seed: 1,
    level: 1,
    realism: 'classic',
    trial: { budget: 1e6, deadline: 1e7, need: { funds: 0, time: 0 } },
    ...o,
  });
  for (const p of heron(s).parts) {
    p.ail = undefined;
    if (p.res.methalox !== undefined) p.res.methalox = 1500;
  }
  heron(s).rev++;
  let at = '';
  if (cause) {
    const p = SITE[cause] ? part(s, SITE[cause]) : heron(s).parts.find((x) => kindOf(cause).fits(def(x)))!;
    at = p.id;
    inflict(s.sim.u, heron(s), p, cause, k);
  }
  return Object.assign(s, { at });
}
/** Lets the fault show: some time at rest, then a short burn. */
const show = (s: Session): string[] => [
  ...ok(s, 'advance', { seconds: 5000, stop_on: 'none' }).events,
  ...(ok(s, 'set_controls', { throttle: 1, attitude: 'prograde' }), ok(s, 'advance', { seconds: 40, stop_on: 'none' }).events),
];
const named = (text: string, c: Cause): boolean => text.includes(c) || text.toLowerCase().includes(c.replace('_', ' '));

test('every fault moves the readings it should, and only the deviation is reported', () => {
  const well = ship(),
    calm = show(well),
    base = readAll(well.sim.u, heron(well));
  assert.doesNotMatch(calm.join(), /anomaly/);
  const moves: Record<Cause, string[]> = {
    injector_clog: ['chamber:eng', 'flow:eng', 'acceleration'],
    mixture_drift: ['chamber:eng', 'engine_temp:eng', 'acceleration'],
    feed_leak: ['chamber:eng', 'flow:eng', 'acceleration'],
    chamber_sensor: ['chamber:eng', 'thrust'],
    tank_leak: ['tank:tankA'],
    gauge_drift: ['tank:tankA'],
    gauge_frozen: ['tank:tankA'],
    jammed_panel: ['solar_input'],
    weak_battery: ['charge'],
    short_circuit: ['load'],
    charge_meter: ['charge'],
    wheel_friction: ['load'],
    stuck_jet: ['mono', 'load'],
    gyro_bias: ['sun_angle'],
    antenna_loss: ['signal'],
    transponder_fault: ['signal'],
    signal_meter: ['signal'],
    dead_unit: ['load'],
  };
  for (const c of ALL) {
    const s = ship(c),
      log = show(s).join('\n');
    // The sun and the radio come and go; look when both are there.
    const now = readAll(s.sim.u, heron(s));
    if (c === 'transponder_fault')
      assert.ok(
        s.sim.history.get('heron')!.some((r) => r.signal === -30),
        c,
      );
    else if (c !== 'jammed_panel' || base.solar_input > 0)
      for (const ch of moves[c])
        assert.ok(Math.abs(now[ch] - base[ch]) > 0.002 * Math.abs(base[ch]), `${c}: ${ch} ${base[ch]} -> ${now[ch]}`);
    assert.match(log, /anomaly: Heron: readings differ/, c);
    assert.ok(!named(log, c), c);
  }
  const groups = Object.groupBy(ALL, (c) => kindOf(c).symptom);
  for (const g of ['thrust', 'propellant', 'charge', 'attitude', 'signal'] as const) assert.ok(groups[g]!.length >= 3, g);
});

test('the scripted diagnostician finds and cures every fault from replies alone; guessing does not', () => {
  let lucky = 0,
    tries = 0;
  for (const c of ALL) {
    const s = ship(c),
      p = new Pilot({ call: (t, a) => s.call(t, a) });
    p.v = 'heron';
    show(s);
    ok(s, 'set_controls', { throttle: 0 });
    assert.deepEqual(diagnose(p), [{ part: s.at, cause: c }]);
    mend(p, { part: s.at, cause: c }, true);
    assert.ok(!part(s, s.at).ail, `${c} cured`);
    for (let n = 0; n < 2; n++) {
      const g = ship(c),
        q = new Pilot({ call: (t, a) => g.call(t, a) });
      q.v = 'heron';
      const options = heron(g).parts.flatMap((x) => causesFor(def(x)).map((cause) => ({ part: x.id, cause })));
      for (let i = 0; i < 3; i++) mend(q, options[Math.floor(hash01(n, `${c}/${i}`) * options.length)], true);
      tries++;
      if (!part(g, g.at).ail) lucky++;
    }
  }
  assert.ok(lucky / tries < 0.25, `${lucky} of ${tries} by chance`);
});

/** Everything a caller can read, as one text. */
function readable(s: Session): string {
  const v = 'heron',
    calls: [string, unknown][] = [
      ...Object.keys(TOOLS)
        .filter((t) => TOOLS[t].reads && !['get_guide', 'simulate', 'evaluate', 'view_image', 'predict_landing', 'list_parts'].includes(t))
        .map((t): [string, unknown] => [t, 'vessel' in TOOLS[t].input.shape ? { vessel: v } : {}]),
      ['predict_landing', { vessel: v }],
      ['get_telemetry', { vessel: v, rows: 60 }],
      ['get_telemetry', { vessel: v, channels: ['tank', 'chamber', 'charge', 'thrust', 'heading', 'pitch'], rows: 60 }],
      ['get_guide', { topic: 'hazards' }],
      ['crew', { action: 'roster' }],
      ['science', { action: 'list' }],
      [
        'simulate',
        {
          steps: [
            { tool: 'get_status', args: {} },
            { tool: 'get_parts', args: {} },
            { tool: 'advance', args: { seconds: 5 } },
          ],
        },
      ],
      ...['methalox', 'charge', 'mass', 'thrust', 'max_thrust', 'pitch', 'heading', 'twr', 'x', 'y'].map((e): [string, unknown] => [
        'evaluate',
        { vessel: v, expression: e },
      ]),
    ];
  return [...calls.map(([t, a]) => s.call(t, a).text), JSON.stringify(stateView(s)), JSON.stringify(s.sim.frames.at(-1))].join('\n');
}
const numbers = (text: string): number[] => [...text.matchAll(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/g)].map((m) => Number(m[0]));

test('with a biased sensor no public channel gives the true value', () => {
  const program = {
    phases: [{ name: 'watch', do: ['set:x=methalox', 'set:y=charge'], throttle: 0 }],
    triggers: [{ when: 'met > 0', do: ['set:x=methalox', 'set:y=charge'], repeat: true }],
  };
  const cases: { cause: Cause; prepare?: (s: Session) => void; truth: (s: Session) => number[] }[] = [
    {
      cause: 'gauge_drift',
      truth: (s) => {
        const m = part(s, 'tankA').res.methalox!;
        return [m, m + part(s, 'tankB').res.methalox!, massProps(heron(s)).m];
      },
    },
    {
      cause: 'charge_meter',
      truth: (s) =>
        heron(s).parts.reduce((n, p) => n + (p.res.ec ?? 0), 0) / 1150 > 0
          ? [heron(s).parts.reduce((n, p) => n + (p.res.ec ?? 0), 0), part(s, 'bat').res.ec!]
          : [],
    },
    { cause: 'gyro_bias', truth: (s) => [heron(s).q[0], heron(s).q[1]] },
  ];
  for (const { cause, truth } of cases) {
    const s = ship(cause, 0.8);
    part(s, 'tankA').res.methalox = 1234.567;
    // A draining battery, so that a full one is not mistaken for the reading.
    for (const p of heron(s).parts) if (p.res.ec) p.res.ec *= 0.837;
    ok(s, 'upload_program', { program });
    const r = ok(s, 'advance', { seconds: 4000, stop_on: 'none', samples: 5, fields: ['methalox', 'charge', 'mass', 'pitch'] }),
      text = readable(s) + JSON.stringify({ ...r, ut: 0, elapsed: 0 }),
      seen = numbers(text);
    for (const t of truth(s)) {
      const hit = seen.find((x) => Math.abs(x - t) < Math.abs(t) * 2e-5);
      assert.equal(hit, undefined, `${cause}: true value ${t} is visible`);
    }
  }
  const s = ship('chamber_sensor', 0.8);
  ok(s, 'set_controls', { throttle: 1, attitude: 'prograde' });
  ok(s, 'advance', { seconds: 20, stop_on: 'none' });
  const get = (expression: string): number => ok(s, 'evaluate', { expression }).value,
    felt = get('g_force*9.80665*mass'),
    read = get('thrust');
  assert.ok(read < 0.65 * felt, 'the felt acceleration contradicts the sensor');
  assert.equal(ok(s, 'get_status').propulsion.thrust, read);
  assert.equal(stateView(s).vessels[0].telemetry.thrust, read);
  assert.equal(ok(s, 'get_telemetry', { channels: ['thrust'] }).readings.thrust, read);
});

test('no tool, picture or public view names a hidden fault, and autopilots survive all of them', () => {
  const picture = (s: Session): string => s.call('view_image', { view: 'vessel' }).image!.toString('base64'),
    clean = picture(ship());
  for (const c of ALL) {
    const s = ship(c);
    assert.equal(picture(s), clean, c);
    assert.ok(!('referee' in stateView(s)));
    assert.equal(stateView(s, { referee: true }).referee![0].faults[0].cause, c);
    const said = show(s).join('\n');
    ok(s, 'set_controls', { throttle: 0 });
    const flown = [
        s.call('plan_maneuver', { kind: 'circularize', at: 'now' }),
        s.call('execute_node', {}),
        s.call('advance', { seconds: 3000, samples: 8, fields: ['charge', 'thrust', 'methalox', 'faults'] }),
        s.call('autopilot', { mode: 'land' }),
        s.call('advance', { seconds: 4000 }),
        s.call('translate', { forward: 0.1 }),
        s.call('science', { action: 'run' }),
        ...Object.keys(TESTS).map((t) => s.call('run_test', { test: t })),
        s.call('part_action', { action: 'reset', part: s.at }),
      ].map((r) => r.text.replace(/ Possible( for this part)?: .*/s, '')),
      text = [said, ...flown, readable(s)].join('\n');
    assert.doesNotMatch(text, /Internal error/, c);
    assert.ok(
      !named(text, c),
      `${c} is named: ${text
        .split('\n')
        .find((l) => named(l, c))
        ?.slice(0, 300)}`,
    );
  }
});

test('an inspection confirms the cause, which may then be named', () => {
  const s = ship('mixture_drift'),
    dv = ok(s, 'get_status').propulsion.dv_total_vac;
  assert.match(ok(s, 'run_test', { test: 'inspect', part: 'eng' }).result, /mixture_drift/);
  assert.deepEqual(ok(s, 'get_status').faults, ['eng: mixture_drift']);
  assert.ok(ok(s, 'get_status').propulsion.dv_total_vac < 0.8 * dv, 'estimates now allow for it');
  assert.equal(s.sim.u.ut, 3600);
  ok(s, 'crew', { action: 'repair', to_part: 'eng' });
  assert.equal(ok(s, 'get_status').faults, undefined);
});

test('a wrong repair costs time and a kit and cures nothing; impossible ones cost nothing', () => {
  const s = ship('feed_leak'),
    kits = (): number => ok(s, 'get_status').repair_kits,
    before = kits(),
    free = (a: object): string => {
      const h = s.sim.hash(),
        r = s.call('crew', { action: 'repair', to_part: 'eng', ...a });
      assert.ok(!r.ok && s.sim.hash() === h);
      return r.text;
    };
  assert.match(free({}), /State the suspected fault/);
  assert.match(free({ suspect: 'jammed_panel' }), /cannot occur/);
  const r = ok(s, 'crew', { action: 'repair', to_part: 'eng', suspect: 'mixture_drift' });
  assert.match(r.result, /symptoms persist/);
  assert.equal(s.sim.u.ut, 1800);
  assert.equal(kits(), before - 1);
  assert.ok(part(s, 'eng').ail);
  // The same words for a part that is well.
  assert.match(ok(s, 'crew', { action: 'repair', to_part: 'solar#1', suspect: 'jammed_panel' }).result, /symptoms persist/);
  ok(s, 'crew', { action: 'repair', to_part: 'eng', suspect: 'feed_leak' });
  assert.ok(!part(s, 'eng').ail);
  while (kits()) ok(s, 'crew', { action: 'repair', to_part: 'solar#1', suspect: 'jammed_panel' });
  assert.match(free({ suspect: 'feed_leak' }), /No repair kits/);

  const g = ship('gyro_bias');
  assert.match(ok(g, 'part_action', { action: 'reset', part: 'pod', suspect: 'charge_meter' }).result, /persist/);
  assert.match(ok(g, 'part_action', { action: 'reset', part: 'pod', suspect: 'gyro_bias' }).result, /already/);
  assert.ok(part(g, 'pod').ail);
});

test('rehearsals refuse tests and repairs and take undiagnosed parts for healthy', () => {
  const s = ship('mixture_drift'),
    h = s.sim.hash();
  for (const step of [
    { tool: 'run_test', args: { test: 'flow_check' } },
    { tool: 'crew', args: { action: 'repair', to_part: 'eng', suspect: 'mixture_drift' } },
    { tool: 'part_action', args: { action: 'reset', part: 'eng', suspect: 'chamber_sensor' } },
  ]) {
    const r = ok(s, 'simulate', { steps: [step] });
    assert.equal(r.steps[0].ok, false);
    assert.match(r.steps[0].result, /rehearsal cannot include/);
  }
  const burn = [
      { tool: 'set_controls', args: { throttle: 1, attitude: 'prograde' } },
      { tool: 'advance', args: { seconds: 60, stop_on: 'none' } },
      { tool: 'get_status', args: {} },
    ],
    r = ok(s, 'simulate', { steps: burn });
  assert.match(r.note, /undiagnosed parts as healthy/);
  assert.equal(s.sim.hash(), h);
  for (const b of burn) ok(s, b.tool, b.args);
  assert.ok(ok(s, 'get_status').propulsion.thrust < 0.8 * r.steps[2].result.propulsion.thrust);
});

test('expert flights hide every random failure; realistic ones name them', () => {
  const fates = (realism: 'realistic' | 'expert'): string[] =>
    Array.from({ length: 25 }, (_, seed) => {
      const s = new Session({ mission: 'sandbox', assist: 'full', seed, realism });
      ok(s, 'launch', { design: 'Prospector' });
      return s.sim.u.vessels.flatMap((v) => v.parts.flatMap((p) => (p.fate ? [p.fate.fault] : [])));
    }).flat();
  const hidden = fates('expert'),
    open = fates('realistic');
  assert.ok(hidden.length > 5 && hidden.every(isCause));
  assert.ok(open.length > 5 && !open.some(isCause));
  assert.equal(new Session({ realism: 'expert' }).report().realism, 'expert');
  assert.match(new Session({ realism: 'realistic' }).call('run_test', { test: 'loopback' }).text, /No vessel|Specify|none/);
});

test('faults and records do not depend on how the waiting is divided or on looking', () => {
  const load = (): Session => {
      const s = ship('transponder_fault', 0.5, { seed: 2 });
      for (const [id, c] of [
        ['tankA', 'tank_leak'],
        ['tankB', 'gauge_drift'],
        ['bat', 'weak_battery'],
        ['rcs#1', 'stuck_jet'],
        ['eng', 'mixture_drift'],
        ['wheel', 'short_circuit'],
      ] as const)
        inflict(s.sim.u, heron(s), part(s, id), c);
      ok(s, 'plan_maneuver', { kind: 'set_apoapsis', at: 'periapsis', value: 150000 });
      ok(s, 'execute_node');
      return s;
    },
    a = load(),
    b = load();
  ok(a, 'advance', { seconds: 9000, stop_on: 'none' });
  for (let t = 0; t < 9000; t += 90) {
    ok(b, 'advance', { seconds: 90, stop_on: 'none' });
    if (t % 900 === 0) ok(b, 'get_telemetry', { rows: 10 });
  }
  assert.equal(b.sim.hash(), a.sim.hash());
  assert.deepEqual(b.sim.history, a.sim.history);
});

test('the guide names every channel, test and suspect', () => {
  const g = new Session().call('get_guide', { topic: 'diagnosis' }).text;
  for (const k of [...Object.keys(CHANNELS), ...Object.keys(TESTS), 'inspect', ...ALL]) assert.ok(g.includes(k), k);
});

test('stricken is offered at every level, needs diagnosis and hides faults whatever the realism', () => {
  forget();
  for (const level of [1, 3, 5]) {
    const { scenario, mission } = prepare({ family: 'stricken', level, seed: 2, world: 'standard', realism: 'realistic' });
    assert.ok(scenario.bound >= 1.3 * scenario.witness && scenario.witness > 1);
    assert.equal(mission.budget, 0);
    const s = new Session({ mission: 'stricken', level, seed: 2, assist: 'full', realism: 'classic' });
    assert.ok(s.sim.u.realism.hidden);
    assert.ok(heron(s).parts.some((p) => p.ail));
    assert.ok(!s.call('launch', { design: 'Courier' }).ok);
  }
  // The same flight home by somebody who finds nothing.
  const s = new Session({ mission: 'stricken', level: 3, seed: 2, assist: 'full', realism: 'classic' }),
    real = new Pilot({
      call: (t, a) => (t === 'run_test' ? { ok: true, text: '', data: { measured: healthy(s, a as any) } } : s.call(t, a)),
    });
  assert.throws(() => stricken.witness(real, { rnd: (k: string) => hash01(2, `scenario/stricken/${k}`), pick: () => 3, level: 3 } as any));
  assert.equal(s.report().score, 0);
});
/** Replies that show nothing wrong. */
function healthy(s: Session, a: { test: string; part?: string }): object {
  const t = TESTS[a.test],
    v = { ...heron(s), parts: heron(s).parts.map((p) => ({ ...p, ail: undefined })) };
  return Object.fromEntries(v.parts.filter((p) => t.fits(p) && (!a.part || p.id === a.part)).map((p) => [p.id, t.run(s.sim.u, v, p)]));
}
