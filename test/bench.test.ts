import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { cause, type Ending, follow, type Mark } from '../src/bench/causes.ts';
import { bench } from '../src/bench/cli.ts';
import { trespass, forbidden } from '../src/bench/episode.ts';
import { Ledger } from '../src/bench/ledger.ts';
import { type Api, cost, keySource, loadParticipant, type Participant, parseParticipant, worstCost } from '../src/bench/participant.ts';
import { analyse, htmlReport, textReport } from '../src/bench/report.ts';
import { counted, readManifest, runSuite, type Slot, slots } from '../src/bench/run.ts';
import { chi2Quantile, estimate, type Groups, planned, tQuantile } from '../src/bench/stats.ts';
import { loadSuite, parseSuite, type Suite } from '../src/bench/suite.ts';
import type { Design } from '../src/core/design.ts';
import { cross, len, norm, qbetween, scale } from '../src/core/vec.ts';
import { placeInOrbit } from '../src/missions/setup.ts';
import type { Usage } from '../src/eval/runner.ts';
import { Session } from '../src/server/session.ts';

const KEY = 'sk-test-4f1c9b7e2d',
  tmp = (): string => mkdtempSync(join(tmpdir(), 'fp-bench-')),
  servers: { close(): unknown }[] = [];
after(() => {
  for (const s of servers) s.close();
});
process.env.FARPOINT_API_KEY = KEY;

// ---- Stand-ins ----

type Step = [tool: string, args: unknown];
const HOP: Step[] = [
  ['launch', { design: 'Hopper' }],
  ['set_controls', { attitude: 'up' }],
  ['stage', {}],
  ['advance', { until: 'flameout == 1', seconds: 60 }],
  ['stage', {}],
  ['stage', {}],
  ['advance', { until: 'landed == 1', seconds: 3000 }],
  ['recover_vessel', {}],
  ['finish_mission', {}],
];
interface Asked {
  /** Replies already in this conversation. */ turn: number;
  body: string;
  key: string;
}
/** A model server in each format. The answer is a tool call, plain text for null, or a status code. */
const model = async (answer: (q: Asked) => Step | null | number): Promise<{ url: string; asked: number }> => {
  const out = { url: '', asked: 0 };
  const srv = createServer((req, res) => {
    let body = '';
    req
      .on('data', (d) => (body += d))
      .on('end', () => {
        out.asked++;
        const anth = req.url!.includes('/messages'),
          sent = JSON.parse(body),
          key = String(req.headers['x-api-key'] ?? req.headers.authorization),
          turn = (sent.messages ?? sent.input).filter(
            (m: { role?: string; type?: string }) => m.role === 'assistant' || m.type === 'function_call',
          ).length,
          a = answer({ turn, body, key });
        res.setHeader('content-type', 'application/json');
        if (typeof a === 'number') {
          res.writeHead(a).end(`{"error":"refused for key ${key}"}`);
          return;
        }
        res.end(
          JSON.stringify(
            anth
              ? {
                  content: a ? [{ type: 'tool_use', id: `t${turn}`, name: a[0], input: a[1] }] : [{ type: 'text', text: 'standing by' }],
                  usage: { input_tokens: 100, cache_read_input_tokens: 8000, cache_creation_input_tokens: 400, output_tokens: 50 },
                }
              : req.url!.includes('/responses')
                ? {
                    status: 'completed',
                    output: a
                      ? [{ type: 'function_call', call_id: `t${turn}`, name: a[0], arguments: JSON.stringify(a[1]) }]
                      : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'standing by' }] }],
                    usage: {
                      input_tokens: 8500,
                      output_tokens: 50,
                      input_tokens_details: { cached_tokens: 8000, cache_write_tokens: 400 },
                    },
                  }
                : {
                    choices: [
                      {
                        message: {
                          role: 'assistant',
                          content: a ? null : 'standing by',
                          tool_calls: a
                            ? [{ id: `t${turn}`, type: 'function', function: { name: a[0], arguments: JSON.stringify(a[1]) } }]
                            : undefined,
                        },
                      },
                    ],
                    usage: { prompt_tokens: 8500, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 8000 } },
                  },
          ),
        );
      });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  servers.push(srv);
  out.url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return out;
};
const PRICES = { input: 4, cachedInput: 0.4, cacheWrite: 5, output: 20 },
  api = (id: string, baseUrl: string, provider = 'anthropic', more = {}): Participant =>
    parseParticipant({ id, kind: 'api', provider, model: 'stand-in', baseUrl, maxTokens: 1000, prices: PRICES, ...more }),
  LIMITS = { turns: 30, toolCalls: 30, tokens: 1e6, dollars: 5, minutes: 5 },
  hop = (seed: number, more = {}): object => ({
    mission: 'hop',
    seed,
    assist: 'manual',
    realism: 'classic',
    world: 'standard',
    purpose: 'held-out',
    ...more,
  }),
  suiteOf = (instances: object[], limits = {}): Suite =>
    parseSuite({ name: 't', about: 'Test.', limits: { ...LIMITS, ...limits }, instances }),
  play = (
    suite: Suite,
    participants: Participant[],
    out = tmp(),
    more = {},
  ): Promise<Awaited<ReturnType<typeof runSuite>> & { out: string; list: Slot[] }> =>
    runSuite({ suite, participants, out, parallel: 4, maxDollars: 100, allowDefaultKey: false, log: () => undefined, ...more }).then(
      (r) => ({
        ...r,
        out,
        list: slots(out, readManifest(out)),
      }),
    );
/** Everything a run left on disk. */
const disk = (dir: string): string =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => readFileSync(join(f.parentPath, f.name), 'latin1'))
    .join('\n');
/** An agent program that flies the hop over the tool address and then does something. */
const agent = (id: string, end: string, steps: Step[] = HOP, more = {}): Participant => {
  const file = join(tmp(), 'agent.mjs');
  writeFileSync(
    file,
    `import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
const [url, prompt, urls] = process.argv.slice(2);
const call = async (name, args, at = url) => (await (await fetch(at.replace('/mcp', '/api/tool'), { method: 'POST', body: JSON.stringify({ name, args }) })).json());
const files = readdirSync('.').join();
for (const [name, args] of ${JSON.stringify(steps)}) await call(name, args);
${end}`,
  );
  return parseParticipant({
    id,
    kind: 'command',
    command: [process.execPath, file, '{url}', '{prompt_file}', '{urls}'],
    dollarsPerEpisode: 0,
    ...more,
  });
};

// ---- Suites ----

test('a repeated seed is refused with both entries named, except for arrangements of one scenario', () => {
  assert.throws(() => suiteOf([hop(7), hop(8), { ...hop(7), mission: 'orbit' }]), /instance 1 \(hop-s7\) and instance 3 \(orbit-s7\)/);
  assert.throws(() => suiteOf([hop(7), hop(7)]), /own seed/);
  const team = { team: ['pilot', 'engineer'] },
    s = suiteOf([hop(7), hop(7, { arrangement: 'divided', ...team }), hop(7, { arrangement: 'switching', ...team })]);
  assert.equal(s.instances.length, 3);
  assert.throws(() => suiteOf([hop(7), hop(7, { arrangement: 'divided', ...team, assist: 'full' })]), /own seed/);
});
test('the shipped suites load, and no held-out seed is used elsewhere', () => {
  const dir = 'bench/suites',
    use = new Map<number, string>();
  for (const f of readdirSync(dir)) {
    const s = loadSuite(join(dir, f));
    for (const i of s.instances) {
      const other = use.get(i.seed);
      assert.ok(!other || other === f || i.purpose === 'development', `${f} and ${other} share seed ${i.seed}`);
      use.set(i.seed, f);
    }
  }
  assert.equal(loadSuite(join(dir, 'screen.json')).instances.length, 24);
  assert.equal(loadSuite(join(dir, 'final.json')).instances.length, 48);
  assert.equal(new Set(loadSuite(join(dir, 'teams.json')).instances.map((i) => i.seed)).size, 8);
});

// ---- Episodes ----

test('two participants start from equal states; a quitter is scored as it stands and marked unfinished', async () => {
  const flier = await model(({ turn }) => HOP[turn] ?? null),
    quitter = await model(({ turn }) => [...HOP.slice(0, 4), ['advance', { seconds: 60 }] as Step][turn] ?? null),
    r = await play(suiteOf([hop(1), hop(2)]), [api('flier', flier.url), api('quitter', quitter.url, 'openai')]),
    get = (id: string, seed: number) => counted(r.list.find((s) => s.participant.id === id && s.instance.seed === seed)!)!;
  for (const seed of [1, 2]) {
    const [a, b] = [get('flier', seed), get('quitter', seed)];
    assert.equal(a.startHash, b.startHash);
    assert.equal(a.status, 'finished');
    assert.ok(a.score > 90);
    assert.equal(b.status, 'unfinished');
    assert.ok(b.score > 0 && b.score < 60, String(b.score));
    assert.deepEqual(a.usage, { input: 900, cached: 72000, cacheWrite: 3600, output: 450 });
    assert.ok(Math.abs(a.dollars! - (900 * 4 + 72000 * 0.4 + 3600 * 5 + 450 * 20) / 1e6) < 1e-9);
  }
  assert.notEqual(get('flier', 1).startHash, get('flier', 2).startHash);
  assert.ok(!disk(r.out).includes(KEY));
});

test('a failing endpoint makes episodes invalid; they are repeated on the next run and finished ones are not', async () => {
  let broken = true;
  const srv = await model(({ turn }) => (broken && turn === 3 ? 401 : (HOP[turn] ?? null))),
    good = await model(({ turn }) => HOP[turn] ?? null),
    suite = suiteOf([hop(1)]),
    who = [api('weak', srv.url), api('good', good.url)],
    first = await play(suite, who),
    weak = first.list.find((s) => s.participant.id === 'weak')!;
  assert.equal(weak.attempts[0]!.status, 'invalid');
  assert.match(weak.attempts[0]!.end, /401.*FARPOINT_API_KEY/);
  assert.ok(!disk(first.out).includes(KEY), 'the endpoint repeated the key in its message');
  const a = analyse(first.out).entrants.find((e) => e.participant === 'weak')!;
  assert.deepEqual([a.invalid, a.missing, a.overall], [1, 1, null]);
  broken = false;
  const asked = good.asked,
    second = await play(suite, who, first.out);
  assert.deepEqual([second.played, second.skipped, good.asked], [1, 1, asked]);
  const b = analyse(first.out).entrants.find((e) => e.participant === 'weak')!;
  assert.deepEqual([b.invalid, b.missing, b.finished], [1, 0, 1]);
  await assert.rejects(play(suiteOf([hop(2)]), who, first.out), /different version of suite/);
  await assert.rejects(play(suite, [api('weak', srv.url, 'anthropic', { maxTokens: 999 })], first.out), /different settings/);
});

test('a conversation that outgrows the model is scored, not discarded', async () => {
  const srv = createServer((q, r) => {
    q.resume().on('end', () => r.writeHead(400).end('{"error":"prompt is too long: 250000 tokens > 200000 maximum"}'));
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  servers.push(srv);
  const r = await play(suiteOf([hop(1)]), [api('a', `http://127.0.0.1:${(srv.address() as AddressInfo).port}`)]);
  assert.equal(counted(r.list[0])?.end, 'context window full');
});

test('the spending limit is never exceeded, also after resuming', async () => {
  const srv = await model(({ turn }) => HOP[turn] ?? null),
    suite = suiteOf([1, 2, 3, 4, 5, 6].map((s) => hop(s))),
    who = [api('a', srv.url)],
    // One episode costs about 0.06; the first request alone is reserved at about 0.2.
    max = 0.33,
    r = await play(suite, who, undefined, { maxDollars: max, parallel: 2 });
  assert.match(r.halted!, /spending limit/);
  assert.ok(r.played >= 1 && r.played < 6, String(r.played));
  assert.ok(r.spent <= max && r.spent > 0.05, String(r.spent));
  const asked = srv.asked,
    again = await play(suite, who, r.out, { maxDollars: r.spent + 0.01 });
  assert.equal(srv.asked, asked, 'no request once the money is gone');
  assert.equal(again.spent, r.spent);
  const e = analyse(r.out).entrants[0];
  assert.equal(e.invalid, 0);
  assert.equal(e.missing, 6 - r.played);
  const rest = await play(suite, who, r.out);
  assert.equal(rest.played, 6 - r.played);
  assert.ok(rest.spent > r.spent);
});
test('money set aside for a request that was cut off stays spent', () => {
  const f = join(tmp(), 'spending.jsonl'),
    a = new Ledger(f, 10);
  a.settle(a.reserve('x', 5)!, 1);
  assert.equal(a.reserve('x', 9.5), null);
  assert.notEqual(a.reserve('y', 6), null);
  writeFileSync(f, readFileSync(f, 'utf8') + '{"id":3,"epis');
  const b = new Ledger(f, 10);
  assert.equal(b.total, 7);
  assert.equal(b.reserve('y', 4), null);
  b.settle(b.reserve('y', 3)!, 0);
  assert.equal(new Ledger(f).total, 7);
});

test('limits end an episode as it stands, whatever the participant', async () => {
  const busy = await model(() => ['get_status', {}]),
    r = await play(suiteOf([hop(1)], { toolCalls: 5 }), [
      api('model', busy.url),
      agent('program', `for (;;) { const r = await call('get_status', {}); if (/episode has ended/.test(r.text)) break; }`, []),
    ]);
  for (const s of r.list) {
    const x = counted(s)!;
    assert.deepEqual([x.status, x.end, x.report.toolCalls, x.cause?.id], ['unfinished', 'tool call limit', 5, 'limit'], s.participant.id);
  }
  const t = await play(suiteOf([hop(1)], { turns: 3 }), [api('model', busy.url)]);
  assert.equal(counted(t.list[0])!.end, 'turn limit');
});

test('agent programs: empty directory, no keys, usage, trespass and crashes', async () => {
  process.env.OTHER_API_KEY = 'other-secret-value';
  const tell = `console.log(JSON.stringify({ files, key: process.env.FARPOINT_API_KEY ?? 'none', other: process.env.OTHER_API_KEY }));
writeFileSync('usage.json', JSON.stringify({ input: 10, cached: 0, cacheWrite: 0, output: 5, dollars: 0.25 }));`;
  const r = await play(suiteOf([hop(1)]), [
      agent('fair', tell, HOP, { env: ['OTHER_API_KEY'], dollarsPerEpisode: 2 }),
      agent('nosy', `console.log('cat ${process.cwd().replaceAll('\\', '/')}/src/core/sim.ts');`),
      agent('crash', 'process.exit(3);', HOP.slice(0, 3)),
      agent('early', '', HOP.slice(0, 3)),
    ]),
    of = (id: string) => r.list.find((s) => s.participant.id === id)!,
    log = readFileSync(join(r.out, of('fair').name, 'attempt-1', 'agent.log'), 'utf8');
  assert.deepEqual(JSON.parse(log), { files: 'prompt.txt', key: 'none', other: '[OTHER_API_KEY]' });
  const fair = counted(of('fair'))!;
  assert.deepEqual([fair.status, fair.dollars, fair.usage?.input, fair.excluded], ['finished', 0.25, 10, undefined]);
  assert.equal(r.spent, 0.25);
  assert.match(counted(of('nosy'))!.excluded!, /agent\.log mentions/);
  assert.equal(of('crash').attempts[0]!.status, 'invalid');
  assert.deepEqual([counted(of('early'))!.status, counted(of('early'))!.end], ['unfinished', 'agent program ended']);
  const a = analyse(r.out),
    nosy = a.entrants.find((e) => e.participant === 'nosy')!;
  assert.deepEqual([nosy.excluded, nosy.overall], [1, null]);
  assert.ok(!disk(r.out).includes('other-secret-value'));
});
test('forbidden places are recognised in home notation and escaped JSON', () => {
  const f = join(tmp(), 'x.log'),
    places = forbidden('/runs/x', process.cwd().split('/').slice(0, -1).join('/'));
  writeFileSync(f, 'cd ~/' + process.cwd().split('/').at(-1));
  assert.ok(trespass([f], places));
  writeFileSync(f, '{"path":"src\\/core\\/sim.ts"}');
  assert.ok(trespass([f], places));
  writeFileSync(f, 'the core of the stage; see /tmp/agent-1/notes');
  assert.equal(trespass([f], places), null);
});

test('an agent from outside gets its address and ends the episode by finishing', async () => {
  let told = '';
  const r = await play(suiteOf([hop(1)]), [parseParticipant({ id: 'guest', kind: 'external', dollarsPerEpisode: 0 })], undefined, {
    log: (l: string) => {
      const at = /http:\S+\/mcp/.exec(l)?.[0].replace('/mcp', '');
      if (!at) return;
      told = l;
      void (async () => {
        assert.equal((await fetch(`${at}/api/state`)).status, 404, 'the viewer data stays closed');
        for (const [name, args] of HOP) await fetch(`${at}/api/tool`, { method: 'POST', body: JSON.stringify({ name, args }) });
      })();
    },
  });
  assert.match(told, /guest.*connection\.txt/s);
  assert.equal(counted(r.list[0])!.status, 'finished');
});

test('one scenario in three arrangements: divided members take turns, and no token reaches the disk', async () => {
  const team = { team: ['pilot', 'navigator', 'engineer'] },
    // The pilot asks for time before anyone is ready; the clock moves only once the others had the floor.
    srv = await model(({ turn, body }) => {
      const me = /You are (\w+) \(/.exec(body)?.[1];
      if (me === 'pilot')
        return (
          (
            [
              ['advance', { seconds: 50 }],
              ['advance', { seconds: 50 }],
              ['finish_mission', {}],
            ] as Step[]
          )[turn] ?? null
        );
      if (me) return turn === 0 ? ['ready', {}] : null;
      return /act_as takes another role/.test(body)
        ? (
            [
              ['act_as', { role: 'engineer' }],
              ['list_designs', {}],
              ['act_as', { role: 'pilot' }],
              ['finish_mission', {}],
            ] as Step[]
          )[turn]
        : ['finish_mission', {}];
    }),
    suite = suiteOf([hop(1), hop(1, { arrangement: 'divided', ...team }), hop(1, { arrangement: 'switching', ...team })]),
    r = await play(suite, [api('m', srv.url), agent('p', `writeFileSync('seen.txt', url + urls + readFileSync(prompt, 'utf8'));`, [])]),
    of = (id: string, a: string) => counted(r.list.find((s) => s.participant.id === id && s.instance.arrangement === a)!)!;
  assert.equal(new Set(r.list.map((s) => (s.attempts.at(-1) as { startHash?: string }).startHash)).size, 1);
  const div = of('m', 'divided');
  assert.equal(div.status, 'finished');
  assert.equal(div.report.usage.missionTime, 50);
  assert.deepEqual(Object.keys(div.turns!), ['pilot', 'navigator', 'engineer']);
  assert.deepEqual([of('m', 'switching').status, of('m', 'switching').report.toolErrors], ['finished', 0]);
  const dir = join(r.out, r.list.find((s) => s.participant.id === 'p' && s.instance.arrangement === 'divided')!.name, 'attempt-1'),
    seen = readFileSync(join(dir, 'work-engineer', 'seen.txt'), 'utf8');
  assert.match(seen, /You are engineer/);
  assert.match(seen, /token=\[own token\]/);
  assert.doesNotMatch(disk(r.out), /token=[0-9a-f]{12}/);
  const a = analyse(r.out);
  assert.deepEqual(
    a.comparisons.filter((c) => c.a.startsWith('m') && c.b.startsWith('m')).map((c) => `${c.a}|${c.b}`),
    ['m|m (divided)', 'm|m (switching)', 'm (divided)|m (switching)'],
  );
});

test('keys: provider defaults need permission', () => {
  const p = api('a', 'http://127.0.0.1:1') as Extract<Participant, { kind: 'api' }>;
  assert.equal(keySource(p, false, { FARPOINT_API_KEY: 'x' }), 'FARPOINT_API_KEY');
  assert.throws(() => keySource(p, false, { ANTHROPIC_API_KEY: 'x' }), /--allow-default-key/);
  assert.equal(keySource(p, true, { ANTHROPIC_API_KEY: 'x' }), 'ANTHROPIC_API_KEY');
  assert.throws(() => keySource({ ...p, keyVariable: 'ANTHROPIC_API_KEY' }, false, { ANTHROPIC_API_KEY: 'x' }), /only with/);
  assert.throws(() => parseParticipant({ ...p, apiKey: 'x' }), /apiKey/i);
  assert.throws(() => parseParticipant({ ...p, body: { max_tokens: 1e6 } }), /must not set/);
  assert.throws(() => parseParticipant({ ...p, prices: { ...PRICES, output: null } }), /prices\.output: fill in/);
});
test('doctor asks the model only with --ping', async () => {
  const srv = await model(() => ['hello', {}]),
    f = join(tmp(), 'p.json');
  writeFileSync(f, JSON.stringify(api('a', srv.url)));
  assert.equal(await bench(['doctor', '--participant', f]), 0);
  assert.equal(srv.asked, 0);
  assert.equal(await bench(['doctor', '--participant', f, '--ping']), 0);
  assert.equal(srv.asked, 1);
});

// ---- Statistics ----

test('quantiles and intervals match known values', () => {
  const near = (a: number, b: number, tol = 1e-3): void => assert.ok(Math.abs(a - b) < tol, `${a} is not ${b}`);
  near(tQuantile(0.975, 1), 12.7062);
  near(tQuantile(0.975, 10), 2.22814);
  near(tQuantile(0.8, 42), 0.85026);
  near(tQuantile(0.025, 7), -2.36462);
  near(chi2Quantile(0.95, 1), 3.84146);
  near(chi2Quantile(0.2, 18), 12.857, 2e-3);
  // One family is the ordinary one-sample interval: mean 3, s 1.5811, t(4) 2.7764.
  const one = estimate({ a: [1, 2, 3, 4, 5] })!;
  near(one.low!, 3 - (2.77645 * 1.58114) / Math.sqrt(5));
  // Families count equally whatever their size. Variances of the means 1 and 1/3 give 1.7778 / (1 + 0.0556) degrees of freedom.
  const two = estimate({ a: [9, 11], b: [1, 2, 3] })!;
  near(two.mean, 6);
  near(two.se!, Math.sqrt(4 / 3) / 2);
  near(two.df, 16 / 9 / (1 + 1 / 18));
  assert.equal(estimate({ a: [5], b: [7] })!.low, null);
  near(planned(40, 6, 8), 16.56, 0.01);
});
test('95% intervals for paired differences of two-peaked scores cover 93% to 97% at the real size', () => {
  let x = 5;
  const R = (): number => (x = (x * 48271) % 2147483647) / 2147483647,
    score = (fails: number): number => (R() < fails ? 0 : 60 + 40 * R());
  for (const [a, b] of [
    [Array(6).fill(0.3), Array(6).fill(0.3)],
    [Array(6).fill(0.05), Array(6).fill(0.4)],
    [
      [0, 0.05, 0.1, 0.2, 0.3, 0.4],
      [0.1, 0.3, 0.5, 0.6, 0.8, 0.9],
    ],
  ]) {
    const truth = a.reduce((n, p, i) => n + 80 * (b[i] - p), 0) / 6,
      N = 4000;
    let hits = 0;
    for (let n = 0; n < N; n++) {
      const g: Groups = Object.fromEntries(a.map((p, f) => [f, Array.from({ length: 8 }, () => score(p) - score(b[f]))])),
        e = estimate(g)!;
      if (e.low! <= truth && truth <= e.high!) hits++;
    }
    assert.ok(hits / N > 0.93 && hits / N < 0.97, String(hits / N));
  }
});

// ---- Causes ----

const lander = (fill = 1): Design['parts'] => [
    { id: 'brain', part: 'probe-m' },
    { id: 'tank', part: 'tank-m-4000', on: 'brain', fill },
    { id: 'eng', part: 'eng-loft', on: 'tank' },
    { id: 'power', part: 'rtg', on: 'brain', at: 'side', count: 2 },
  ],
  flight = (mission = 'sandbox', realism: 'classic' | 'realistic' = 'classic') => {
    const s = new Session({ mission, assist: 'full', realism }),
      log = follow(s);
    if (realism === 'realistic') Object.assign(s.sim.u.realism, { failures: false, storms: false, winds: false });
    return {
      s,
      do: (tool: string, args: object = {}): void => {
        const r = s.call(tool, args);
        assert.ok(r.ok, r.text);
      },
      wait: (seconds: number): void => void s.sim.advance(seconds, { stop: 'none' }),
      why: (more: Partial<Ending> = {}) => {
        const r = s.report();
        return cause(log(), {
          score: r.score,
          crewLost: r.crewLost.length,
          ut: s.sim.u.ut,
          deadline: s.sim.u.mission.deadline,
          by: 'agent',
          how: 'finished by the agent',
          ...more,
        });
      },
    };
  },
  /** Falls onto Luma from 60 km. */
  falling = (parts = lander()) => {
    const f = flight(),
      v = placeInOrbit(f.s.sim, { name: 'Lander', parts }, { body: 'luma', pe: -60000, ap: 60000, phase: 180, id: 'l' });
    return { ...f, v };
  };
test('causes: a flight that never reached orbit was lost in ascent', () => {
  const f = flight('hop');
  f.do('launch', { design: 'Hopper' });
  f.do('stage');
  f.wait(3000);
  const c = f.why()!;
  assert.equal(c.id, 'ascent');
  assert.match(c.evidence, /Ada was lost.*Hopper was destroyed/s);
});
test('causes: propellant ran out before the crash, at the time it ran out', () => {
  const f = falling(lander(0.01));
  for (const p of f.v.parts) p.on = true;
  f.do('set_controls', { vessel: 'l', attitude: 'retrograde' });
  f.wait(60);
  f.do('set_controls', { vessel: 'l', throttle: 1 });
  f.wait(1e4);
  const c = f.why()!;
  assert.equal(c.id, 'propellant');
  assert.ok(c.ut > 60 && c.ut < 70, String(c.ut));
  assert.match(c.evidence, /used up its propellant.*destroyed/s);
});
test('causes: power, landing, crew limits, structure', () => {
  const dark = falling(lander().slice(0, 3));
  for (const p of dark.v.parts) if (p.res.ec) p.res.ec = 0.5;
  dark.wait(1e4);
  assert.equal(dark.why()!.id, 'power');
  assert.match(dark.why()!.evidence, /out of electric charge.*destroyed/s);

  const fall = falling();
  fall.wait(1e4);
  assert.equal(fall.why()!.id, 'landing');

  const hungry = flight('sandbox', 'realistic'),
    ship = placeInOrbit(
      hungry.s.sim,
      { name: 'Ship', parts: [{ id: 'pod', part: 'pod-3' }, lander()[3]].map((p) => (p.on ? { ...p, on: 'pod' } : p)) },
      { body: 'tellus', pe: 3e6, ap: 3e6, id: 'c', crew: ['Ada'] },
    );
  for (const p of ship.parts) if (p.res.supplies) p.res.supplies = 0.01;
  hungry.wait(3 * 86400);
  assert.deepEqual([hungry.why()!.id, /no supplies/.test(hungry.why()!.evidence)], ['crew', true]);

  const bent = flight('sandbox', 'realistic'),
    v = placeInOrbit(bent.s.sim, { name: 'Bent', parts: lander() }, { body: 'tellus', pe: 3e5, ap: 3e5, id: 'l' }),
    up = norm(v.r);
  v.r = scale(up, len(v.r) - 296000);
  v.v = scale(up, -600);
  v.q = qbetween([0, 0, 1], norm(cross(up, [0, 0, 1])));
  bent.s.sim.touch(v);
  bent.wait(300);
  assert.equal(bent.why()!.id, 'structure');
});
test('causes: missed encounter, mission time, limits, giving up, unmatched, and none for a good flight', () => {
  const miss = flight();
  placeInOrbit(miss.s.sim, { name: 'Late', parts: lander() }, { body: 'tellus', pe: 2e5, ap: 3e5, id: 'l' });
  miss.do('plan_maneuver', { vessel: 'l', kind: 'circularize', at: 'apoapsis' });
  miss.wait(2e4);
  assert.equal(miss.why()!.id, 'encounter');

  const slow = flight('orbit');
  slow.wait(slow.s.sim.u.mission.deadline + 10);
  assert.equal(slow.why()!.id, 'time');

  const idle = flight('orbit');
  idle.wait(1000);
  assert.deepEqual(
    [idle.why()!.id, idle.why({ by: 'limit', how: 'turn limit' })!.id, idle.why({ score: 75 })!.id],
    ['quit', 'limit', 'unmatched'],
  );
  assert.equal(idle.why({ score: 95 }), null);
});
test('causes: a discarded carrier and a loss made good later are not blamed', () => {
  const m = (ut: number, type: string, msg = '', more: Partial<Mark> = {}): Mark => ({ ut, type, msg, ...more }),
    end: Ending = { score: 70, crewLost: 0, ut: 900, deadline: 1000, by: 'limit', how: 'turn limit' },
    carrier = [
      m(0, 'score', '0', { score: 0 }),
      m(100, 'docked', 'Tug (v1) docked to Depot (d1) and is now part of d1.', { vessel: 'd1' }),
      m(110, 'score', '70', { score: 70 }),
      m(200, 'undocked', 'Tug (v1) undocked from Depot (d1).', { vessel: 'd1' }),
      m(300, 'vessel_lost', 'Tug was destroyed. overheated', { vessel: 'v1', crew: 0 }),
    ];
  assert.equal(cause(carrier, end)!.id, 'limit');
  assert.equal(cause([...carrier.slice(0, 3), carrier[4]], end)!.id, 'landing');
  assert.equal(cause([...carrier.slice(0, 3), carrier[4], m(400, 'rollout', '', { vessel: 'v2' })], end)!.id, 'limit');
});

// ---- Reports ----

test('reports are labelled exploratory and inconclusive when they must be, and not otherwise', async () => {
  const make = async (purpose: string, second: number): Promise<string> => {
    const good = await model(({ turn }) => HOP[turn] ?? null),
      other = await model(({ turn }) => (second && turn >= second ? ['finish_mission', {}] : (HOP[turn] ?? null)));
    return (await play(suiteOf([1, 2, 3].map((s) => hop(s, { purpose }))), [api('one', good.url), api('two', other.url)])).out;
  };
  const same = analyse(await make('development', 0)),
    text = textReport(same);
  assert.match(text, /EXPLORATORY/);
  assert.match(text, /INCONCLUSIVE/);
  const apart = analyse(await make('held-out', 2)),
    t = textReport(apart),
    html = htmlReport(apart);
  assert.doesNotMatch(t + html, /EXPLORATORY|INCONCLUSIVE/);
  assert.match(t, /one minus two: \+9\d\.\d .*, 3 pairs/);
  assert.match(t, /one scored higher\. A true difference of/);
  assert.match(t, /two: gave up early 3/);
  assert.doesNotMatch(html, /<script|(src|href)=/);
});

test('the prepared participants are complete, and each takes its own key', () => {
  for (const f of readdirSync('bench/participants').filter((x) => !x.includes('example'))) {
    const p = loadParticipant(`bench/participants/${f}`) as Api;
    assert.equal(p.id + '.json', f);
    assert.equal(
      keySource(p, false, { FARPOINT_API_KEY: 'o', FARPOINT_ANTHROPIC_API_KEY: 'a' }),
      p.provider === 'openai' ? 'FARPOINT_API_KEY' : 'FARPOINT_ANTHROPIC_API_KEY',
    );
  }
});

test('long requests are charged at their own rates', () => {
  const p = loadParticipant('bench/participants/claude-haiku-5-5.json') as Api,
    u = (input: number): Usage => ({ input, cached: 0, cacheWrite: 0, output: 1000 });
  assert.ok(Math.abs(cost(p.prices, u(100_000)) - 0.0105) < 1e-9);
  assert.ok(Math.abs(cost(p.prices, u(100_001)) - 0.0525) < 1e-4);
  assert.ok(worstCost(p.prices, { input: 100_001, output: 0 }) > 0.06);
});

test('the spending limit covers all runs kept side by side', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fp-runs-')),
    file = join(dir, 'agent.json');
  mkdirSync(join(dir, 'earlier'));
  const l = new Ledger(join(dir, 'earlier', 'spending.jsonl'));
  l.settle(l.reserve('x', 5)!, 5);
  writeFileSync(file, JSON.stringify({ id: 'a', kind: 'command', command: ['true'], dollarsPerEpisode: 3 }));
  assert.equal(await bench(['run', 'bench/suites/smoke.json', '--participant', file, '--out', join(dir, 'now'), '--max-dollars', '7']), 1);
  assert.equal(new Ledger(join(dir, 'now', 'spending.jsonl')).total, 0);
});
