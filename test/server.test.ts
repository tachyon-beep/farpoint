import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Chat, EndpointError, PROVIDERS, run } from '../src/eval/runner.ts';
import { serveHttp } from '../src/server/http.ts';
import { Session } from '../src/server/session.ts';

const text = (r: unknown): string => (r as { content: { text: string }[] }).content[0].text;
const open: { close(): unknown }[] = [];
after(() => {
  for (const o of open) o.close();
});

test('stdio: tools are listed with schemas and can be called', async () => {
  const c = new Client({ name: 't', version: '1' });
  await c.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['src/cli.ts', 'mcp', '--mission', 'orbit', '--log-dir', mkdtempSync(join(tmpdir(), 'fp-'))],
    }),
  );
  try {
    const { tools } = await c.listTools();
    assert.ok(tools.length > 30);
    assert.ok(tools.every((t) => t.inputSchema.type === 'object' && t.description));
    assert.match(text(await c.callTool({ name: 'get_briefing', arguments: {} })), /Artificial Moon/);
    const bad = await c.callTool({ name: 'stage', arguments: { vessel: 'v7' } });
    assert.equal(bad.isError, true);
    assert.match(text(bad), /No vessel 'v7'/);
  } finally {
    await c.close();
  }
});

test('http: a team shares one mission, sees messages, and roles limit commands', async () => {
  const s = new Session({ mission: 'orbit' }),
    http = await serveHttp(s, 0),
    port = (http.address() as AddressInfo).port;
  open.push(http);
  const join = async (name: string, role: string): Promise<Client> => {
    const c = new Client({ name, version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp?name=${name}&role=${role}`)));
    open.push(c);
    return c;
  };
  const a = await join('lead', 'director'),
    b = await join('watch', 'observer');
  await a.callTool({ name: 'launch', arguments: { design: 'Courier' } });
  await a.callTool({ name: 'post_message', arguments: { text: 'go for launch' } });
  assert.match(text(await b.callTool({ name: 'get_status', arguments: {} })), /Courier/);
  assert.match(text(await b.callTool({ name: 'read_messages', arguments: {} })), /go for launch.*lead/s);
  const r = await b.callTool({ name: 'stage', arguments: {} });
  assert.equal(r.isError, true);
  assert.match(text(r), /observer.*director, pilot/s);
  const state = (await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()) as any;
  assert.equal(state.vessels[0].parts.length, 24);
  assert.equal(state.mission.id, 'orbit');
  const evil = await fetch(`http://127.0.0.1:${port}/api/tool`, {
    method: 'POST',
    headers: { origin: 'http://evil.example' },
    body: '{"name":"stage"}',
  });
  assert.equal(evil.status, 403);
  const ghost = await fetch(`http://127.0.0.1:${port}/mcp?name=ghost`, {
    method: 'POST',
    headers: { accept: 'application/json, text/event-stream' },
    body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
  });
  assert.equal(ghost.status, 400);
  assert.ok(!s.clients.has('ghost'));
  assert.equal((await fetch(`http://127.0.0.1:${port}/%2e%2e/package.json`)).status, 404);
});

/** A stand-in model that flies a fixed script in each provider format. */
const model = (script: { name: string; args: unknown }[], fail = false): Promise<string> =>
  new Promise((ok) => {
    let i = 0;
    const srv = createServer((req, res) => {
      req.resume().on('end', () => {
        if (fail && i > 0) {
          res.writeHead(401).end('bad key');
          return;
        }
        const c = script[i++],
          anth = req.url!.includes('/messages');
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify(
            anth
              ? {
                  content: c ? [{ type: 'tool_use', id: 't' + i, name: c.name, input: c.args }] : [{ type: 'text', text: 'done' }],
                  usage: { input_tokens: 5, output_tokens: 2 },
                }
              : req.url!.includes('/responses')
                ? {
                    status: 'completed',
                    output: c
                      ? [{ type: 'function_call', call_id: 't' + i, name: c.name, arguments: JSON.stringify(c.args) }]
                      : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }],
                    usage: { input_tokens: 5, output_tokens: 2 },
                  }
                : {
                    choices: [
                      {
                        message: {
                          role: 'assistant',
                          content: c ? null : 'done',
                          tool_calls: c && [
                            { id: 't' + i, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } },
                          ],
                        },
                      },
                    ],
                    usage: { prompt_tokens: 5, completion_tokens: 2 },
                  },
          ),
        );
      });
    });
    srv.listen(0, '127.0.0.1', () => {
      open.push(srv);
      ok(`http://127.0.0.1:${(srv.address() as AddressInfo).port}`);
    });
  });
const hop = [
  { name: 'launch', args: { design: 'Hopper' } },
  { name: 'set_controls', args: { attitude: 'up' } },
  { name: 'stage', args: {} },
  { name: 'advance', args: { until: 'flameout == 1', seconds: 60 } },
  { name: 'stage', args: {} },
  { name: 'stage', args: {} },
  { name: 'advance', args: { until: 'landed == 1', seconds: 3000 } },
  { name: 'recover_vessel', args: {} },
  { name: 'finish_mission', args: {} },
];

test('runner: a scripted model completes a mission through MCP in every format', async () => {
  for (const provider of PROVIDERS) {
    const { result, file } = await run({
      mission: 'hop',
      assist: 'manual',
      seed: 1,
      model: 'fake',
      provider,
      baseUrl: await model(hop),
      team: ['director'],
      maxTurns: 20,
      maxTokens: 100,
      contextChars: 1e6,
      outDir: mkdtempSync(join(tmpdir(), 'fp-')),
    });
    assert.equal(result.error, null);
    assert.ok((result.score as number) > 90, JSON.stringify(result));
    assert.deepEqual(result.tokens, { input: 45, output: 18 });
    assert.ok(JSON.parse(readFileSync(file, 'utf8')).transcript.length >= 18);
  }
});
test('runner: a failing endpoint ends the run with an error and partial score', async () => {
  const { result } = await run({
    mission: 'hop',
    assist: 'manual',
    seed: 1,
    model: 'fake',
    provider: 'anthropic',
    baseUrl: await model(hop, true),
    team: ['director'],
    maxTurns: 20,
    maxTokens: 100,
    contextChars: 1e6,
    outDir: mkdtempSync(join(tmpdir(), 'fp-')),
  });
  assert.match(result.error as string, /401.*bad key/);
  assert.equal(result.score, 0);
});

test('runner: a waiting teammate keeps getting turns, and odd arguments are errors rather than crashes', async () => {
  let n = 0;
  const srv = createServer((req, res) => {
    let b = '';
    req
      .on('data', (d) => {
        b += d;
      })
      .on('end', () => {
        const pilot = b.includes('You are pilot'),
          i = pilot ? -1 : n++,
          odd = ['null', '[]', '"{}"', '{bad'][i];
        const call = pilot
          ? null
          : i < 4
            ? { name: 'get_briefing', arguments: odd }
            : i < 40
              ? { name: 'get_events', arguments: '{}' }
              : { name: 'finish_mission', arguments: '{}' };
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: call ? null : 'standing by',
                  tool_calls: call ? [{ id: 'c' + i, type: 'function', function: call }] : undefined,
                },
              },
            ],
          }),
        );
      });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  open.push(srv);
  const { result } = await run({
    mission: 'hop',
    assist: 'manual',
    seed: 1,
    model: 'fake',
    provider: 'openai-chat',
    baseUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`,
    team: ['director', 'pilot'],
    maxTurns: 60,
    maxTokens: 100,
    contextChars: 1e6,
    outDir: mkdtempSync(join(tmpdir(), 'fp-')),
  });
  assert.equal(result.error, null);
  assert.equal(result.finished, true);
  assert.equal(result.toolErrors, 4);
  assert.ok((result.turns as Record<string, number>).pilot >= 5, JSON.stringify(result.turns));
});

/** Answers requests to the Responses API with prepared replies and keeps what was asked. */
async function responses(replies: ({ status: number; error: object } | object)[]): Promise<{ url: string; asked: any[] }> {
  const asked: any[] = [],
    srv = createServer((req, res) => {
      let b = '';
      req
        .on('data', (d) => (b += d))
        .on('end', () => {
          asked.push({ path: req.url, key: req.headers.authorization, ...JSON.parse(b) });
          const r = replies[asked.length - 1] as { status?: unknown };
          res.writeHead(typeof r.status === 'number' ? r.status : 200, { 'content-type': 'application/json' }).end(JSON.stringify(r));
        });
    });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  open.push(srv);
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, asked };
}
const talk = (baseUrl: string, more = {}): Chat =>
  new Chat(
    { model: 'm', provider: 'openai', baseUrl, apiKey: 'k', team: ['director'], maxTurns: 9, maxTokens: 500, contextChars: 1e6, ...more },
    'the rules',
    [{ name: 'look', description: 'Look.', inputSchema: { type: 'object', properties: { at: { type: 'string' } } } }],
  );

test('OpenAI Responses: reasoning and calls are sent back whole, and tokens are told apart', async () => {
  const thought = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'x'.repeat(50) },
    call = { type: 'function_call', id: 'fc_1', call_id: 'c1', name: 'look', arguments: '{"at":"moon"}', status: 'completed' },
    { url, asked } = await responses([
      {
        status: 'completed',
        output: [thought, call],
        usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 600, cache_write_tokens: 300 }, output_tokens: 70 },
      },
      { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'seen' }] }] },
    ]),
    chat = talk(url, { body: { reasoning: { effort: 'low' } } });
  chat.user('begin');
  const a = await chat.next();
  assert.deepEqual(a.calls, [{ id: 'c1', name: 'look', args: { at: 'moon' } }]);
  assert.deepEqual(a.used, { input: 100, cached: 600, cacheWrite: 300, output: 70 });
  chat.results([{ call: a.calls[0], text: 'grey', error: false }]);
  const b = await chat.next();
  assert.deepEqual([b.text, b.calls, b.used], ['seen', [], null]);
  const [q, r] = asked;
  assert.deepEqual([q.path, q.key, q.store, q.max_output_tokens, q.reasoning], ['/responses', 'Bearer k', false, 500, { effort: 'low' }]);
  assert.deepEqual(q.tools[0].strict, false);
  assert.deepEqual(q.input, [
    { role: 'developer', content: 'the rules' },
    { role: 'user', content: 'begin' },
  ]);
  assert.deepEqual(r.input.slice(2), [thought, call, { type: 'function_call_output', call_id: 'c1', output: 'grey' }]);
});

test('OpenAI Responses: a reply cut off at the output limit leaves nothing behind that cannot be sent back', async () => {
  const { url, asked } = await responses([
      {
        status: 'incomplete',
        output: [
          { type: 'reasoning', encrypted_content: 'x' },
          { type: 'function_call', call_id: 'c1', name: 'look', arguments: '{"at":"mo', status: 'incomplete' },
        ],
      },
      { status: 'completed', output: [] },
    ]),
    chat = talk(url);
  chat.user('begin');
  assert.deepEqual((await chat.next()).calls, []);
  chat.user('go on');
  await chat.next();
  assert.doesNotMatch(JSON.stringify(asked[1].input), /reasoning|function_call/);
});

test('OpenAI Responses: an empty account ends the attempt at once, a busy server is asked again', async () => {
  const empty = await responses([{ status: 429, error: { type: 'insufficient_quota', code: 'credit_balance_exhausted' } }]),
    busy = await responses([
      { status: 429, error: { code: 'rate_limit_exceeded' } },
      { status: 'completed', output: [] },
    ]);
  const a = talk(empty.url),
    b = talk(busy.url);
  a.user('x');
  b.user('x');
  await assert.rejects(a.next(), (e) => e instanceof EndpointError && e.status === 429);
  assert.equal(empty.asked.length, 1);
  await b.next();
  assert.equal(busy.asked.length, 2);
});

test('OpenAI Responses: long conversations are shortened in one go, so the cache survives the following turns', async () => {
  const step = (i: number): object => ({
      status: 'completed',
      output: [{ type: 'function_call', call_id: `c${i}`, name: 'look', arguments: '{}', status: 'completed' }],
    }),
    { url, asked } = await responses(Array.from({ length: 40 }, (_, i) => step(i))),
    chat = talk(url, { contextChars: 40_000 });
  chat.user('begin');
  for (let i = 0; i < 40; i++) chat.results((await chat.next()).calls.map((call) => ({ call, text: 'y'.repeat(1500), error: false })));
  const rewritten = asked.slice(1).filter((q, i) => {
    const before = asked[i].input;
    return JSON.stringify(q.input.slice(0, before.length)) !== JSON.stringify(before);
  }).length;
  assert.ok(rewritten >= 1 && rewritten <= 3, String(rewritten));
});
