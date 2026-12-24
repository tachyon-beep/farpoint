#!/usr/bin/env node
import type { Provider } from './eval/runner.ts';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { MISSIONS } from './missions/library.ts';
import { FAMILIES } from './scenarios/engine.ts';
import type { Assist, World } from './missions/types.ts';
import { type RealismName, type Role, ROLES, Session } from './server/session.ts';

// Before the options below are read, because bench has its own.
if (process.argv[2] === 'bench') process.exit(await (await import('./bench/cli.ts')).bench(process.argv.slice(3)));

const HELP = `farpoint <command>

  mcp                 MCP server on stdio. Add --view <port> to watch it in a browser.
  serve               HTTP server: MCP at /mcp, viewer at / (default port 8420)
                      Team members connect to /mcp?name=<name>&role=<${ROLES.join('|')}>
  call <tool> [json]  Call one tool on a running HTTP server (--port, --name, --role, --token)
  missions            List missions
  reference [ids...]  Fly the scripted reference solutions and print scores
  replay <log.jsonl>  Re-run a session log and verify every state hash; --page <file.html> also makes a
                      page that shows the flight without a server (--name: who flew)
  play                Let a model fly: --model <id> --provider anthropic|openai|openai-chat [--base-url <url>]
                      [--team director,navigator,...] [--turns 200] [--repeat 1] [--context-chars 600000]
                      Key: ANTHROPIC_API_KEY or OPENAI_API_KEY
  bench               Run suites and compare participants; see farpoint bench help

Divided team: serve --divided pilot,navigator,engineer gives each member its own token and view.
              --switching lets one agent take the roles in turn (act_as).
Referee:      serve --referee also prints a viewer address that shows hidden faults and true contents.
              A divided team always has one.

Common options: --mission <id> --assist manual|standard|full --seed <n> --realism classic|realistic|expert --level 1-5 --world standard|shifted --lock --log-dir <dir> (default runs) --port <n> --host <addr> --allow-host <name>`;

const {
  values: o,
  positionals: [cmd, ...rest],
} = parseArgs({
  allowPositionals: true,
  options: {
    mission: { type: 'string' },
    assist: { type: 'string' },
    seed: { type: 'string' },
    realism: { type: 'string' },
    level: { type: 'string' },
    world: { type: 'string' },
    divided: { type: 'string' },
    switching: { type: 'boolean' },
    referee: { type: 'boolean' },
    lock: { type: 'boolean' },
    'log-dir': { type: 'string' },
    port: { type: 'string' },
    host: { type: 'string' },
    'allow-host': { type: 'string', multiple: true },
    view: { type: 'string' },
    name: { type: 'string' },
    token: { type: 'string' },
    page: { type: 'string' },
    role: { type: 'string' },
    model: { type: 'string' },
    provider: { type: 'string' },
    'base-url': { type: 'string' },
    team: { type: 'string' },
    turns: { type: 'string' },
    'context-chars': { type: 'string' },
    repeat: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});
const die = (m: string): never => {
  console.error(m);
  process.exit(2);
};
const int = (v: string | undefined, d: number, what: string): number => {
  const n = v === undefined ? d : Number(v);
  return Number.isInteger(n) ? n : die(`--${what} must be an integer`);
};
const assist = (o.assist ?? 'standard') as Assist;
if (!['manual', 'standard', 'full'].includes(assist)) die('--assist must be manual, standard or full');
const realism = (o.realism ?? 'classic') as RealismName;
if (!['classic', 'realistic', 'expert'].includes(realism)) die('--realism must be classic, realistic or expert');
if (o.mission && !MISSIONS.some((m) => m.id === o.mission) && !FAMILIES[o.mission])
  die(`Unknown mission '${o.mission}'. Missions: ${MISSIONS.map((m) => m.id).join(', ')}. Scenarios: ${Object.keys(FAMILIES).join(', ')}`);
if (o.world && !['standard', 'shifted'].includes(o.world)) die('--world must be standard or shifted');
if (o.level && !/^[1-5]$/.test(o.level)) die('--level must be 1 to 5');
const logDir = o['log-dir'] ?? fileURLToPath(new URL('../runs', import.meta.url)),
  port = int(o.port, 8420, 'port'),
  seed = int(o.seed, 1, 'seed');
const divided = o.divided?.split(',') as Role[] | undefined;
if (divided && !divided.every((r) => ROLES.includes(r) && r !== 'observer'))
  die(`--divided takes roles from ${ROLES.slice(0, -1).join(', ')}`);
const session = (): Session => {
  const s = new Session({
    mission: o.mission,
    assist,
    seed,
    realism,
    logDir,
    level: o.level === undefined ? undefined : int(o.level, 1, 'level'),
    world: o.world as World | undefined,
    divided: divided && { roles: divided, switching: !!o.switching },
  });
  s.locked = !!o.lock;
  return s;
};

switch (o.help ? 'help' : cmd) {
  case 'mcp': {
    const s = session();
    if (o.view) {
      const { serveHttp } = await import('./server/http.ts');
      await serveHttp(s, int(o.view, 8420, 'view'));
      console.error(`Viewer: http://localhost:${o.view}`);
    }
    await (await import('./server/mcp.ts')).serveStdio(s, o.name);
    break;
  }
  case 'serve': {
    const { serveHttp } = await import('./server/http.ts');
    const s = session(),
      referee = o.referee && !s.division ? randomBytes(12).toString('hex') : undefined;
    await serveHttp(s, port, o.host, o['allow-host'], referee).catch((e: Error) => die(`Cannot listen on port ${port}: ${e.message}`));
    if (!s.division) {
      console.log(`Farpoint: viewer http://localhost:${port}  MCP http://localhost:${port}/mcp`);
      if (referee) console.log(`  referee    http://localhost:${port}/?token=${referee}   (sees everything, keep it from the players)`);
    } else {
      console.log(`Farpoint, divided team. Give each member only its own address:`);
      for (const r of s.division.roles)
        console.log(
          `  ${r.padEnd(10)} http://localhost:${port}/mcp?token=${s.division.token(r)}   holds: ${s.division.duties(r).join(', ')}`,
        );
      console.log(
        `  viewer     http://localhost:${port}/?token=${s.division.token('referee')}   (referee: sees everything, keep it from the members)`,
      );
    }
    break;
  }
  case 'call': {
    if (!rest[0]) die('call needs a tool name');
    let args: unknown;
    try {
      args = rest[1] ? JSON.parse(rest[1]) : {};
    } catch (e) {
      die(`Arguments are not valid JSON: ${(e as Error).message}`);
    }
    const q = new URLSearchParams({
      ...(o.name ? { name: o.name } : {}),
      ...(o.role ? { role: o.role } : {}),
      ...(o.token ? { token: o.token } : {}),
    });
    const r = await fetch(`http://127.0.0.1:${port}/api/tool?${q}`, {
      method: 'POST',
      body: JSON.stringify({ name: rest[0], args }),
    }).catch(() => die(`No server on port ${port}. Start one with: farpoint serve`));
    const b = (await r.json()) as { ok: boolean; text: string; error?: string };
    console.log(b.text ?? b.error);
    process.exitCode = b.ok ? 0 : 1;
    break;
  }
  case 'missions':
    for (const m of MISSIONS) console.log(`${m.id.padEnd(16)} tier ${m.tier}  ${m.title}`);
    for (const f of Object.values(FAMILIES)) console.log(`${f.id.padEnd(16)} level 1-5  ${f.title}`);
    break;
  case 'reference': {
    const { runReference, REFERENCE } = await import('./eval/reference.ts');
    let bad = 0;
    for (const id of rest.length ? rest : Object.keys(REFERENCE)) {
      if (!(id in REFERENCE)) die(`No reference solution for '${id}'. Available: ${Object.keys(REFERENCE).join(', ')}`);
      const t = performance.now(),
        r = runReference(id, seed, logDir, realism),
        ok = r.objectives.every((x) => x.done);
      if (!ok) bad++;
      console.log(
        `${ok ? 'PASS' : 'FAIL'} ${id.padEnd(15)} score ${String(r.score).padStart(5)}  cost ${String(r.usage.netCost).padStart(6)}  days ${(r.usage.missionTime / 21549).toFixed(1).padStart(6)}  calls ${String(r.toolCalls).padStart(3)}  ${((performance.now() - t) / 1000).toFixed(1)} s${r.error ? '  ' + r.error : ''}`,
      );
    }
    process.exitCode = bad ? 1 : 0;
    break;
  }
  case 'replay': {
    if (!rest[0] || !existsSync(rest[0])) die('replay needs an existing log file');
    if (o.page && !existsSync(new URL('../viewer/dist/main.js', import.meta.url))) die('--page needs the viewer: npm run build:viewer');
    const { page, record } = await import('./server/recording.ts'),
      made = o.page ? record(rest[0], o.name ?? 'an agent') : null,
      r = made?.result ?? (await import('./server/replay.ts')).replay(rest[0]);
    console.log(
      `${r.match ? 'MATCH' : `DIVERGED at call ${r.divergedAt}`}: ${r.calls} calls, final hash ${r.finalHash}${r.match ? '' : `, expected ${r.expectedHash}`}, score ${r.session.report().score}`,
    );
    process.exitCode = r.match ? 0 : 1;
    if (made && !r.match) die('No page made: a recording must match its log.');
    if (made) {
      writeFileSync(o.page!, page(made.recording));
      console.log(`Page: ${o.page}`);
    }
    break;
  }
  case 'play': {
    if (!o.model) die('play needs --model');
    const provider = (o.provider ?? 'anthropic') as Provider,
      team = (o.team ?? 'director').split(',') as Role[];
    for (const r of team) if (!ROLES.includes(r)) die(`Unknown role '${r}'`);
    if (!team.includes('director')) die('--team must include director, who starts and finishes missions');
    const { run, PROVIDERS } = await import('./eval/runner.ts');
    if (!PROVIDERS.includes(provider)) die(`--provider must be one of ${PROVIDERS.join(', ')}`);
    for (let i = 0; i < int(o.repeat, 1, 'repeat'); i++) {
      const r = await run({
        mission: o.mission ?? 'orbit',
        assist,
        realism,
        seed: seed + i,
        model: o.model!,
        provider,
        baseUrl: o['base-url'],
        apiKey: provider === 'anthropic' ? process.env.ANTHROPIC_API_KEY : process.env.OPENAI_API_KEY,
        team,
        maxTurns: int(o.turns, 200, 'turns'),
        maxTokens: 16000,
        contextChars: int(o['context-chars'], 600_000, 'context-chars'),
        outDir: logDir,
        port: o.port ? port : undefined,
      });
      console.log(JSON.stringify(r.result, null, 1));
      console.log(`Transcript: ${r.file}`);
      if (r.result.error) process.exitCode = 1;
    }
    break;
  }
  default:
    console.log(HELP);
    if (cmd && cmd !== 'help' && !o.help) process.exitCode = 2;
}
