/** Child process that plays one episode: `node episode.ts <directory>` with a channel to the run that started it. */
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { converse, EndpointError, memberNames, prompt, type Usage } from '../eval/runner.ts';
import { serveHttp } from '../server/http.ts';
import type { Role, Session } from '../server/session.ts';
import { ToolError } from '../server/tools/index.ts';
import { cause, type Cause, follow } from './causes.ts';
import { type Command, cost, keySource, type Participant, redactor, secretNames, worstCost } from './participant.ts';
import { type Instance, type Limits, open } from './suite.ts';

export interface Task {
  episode: string;
  participant: Participant;
  instance: Instance;
  limits: Limits;
  allowDefaultKey: boolean;
  /** Directory of the whole run; agents must not look into it. */ run: string;
}
/**
 * finished: ended by finish_mission. unfinished: scored as it stands. invalid: something other than the participant failed.
 * stopped: the spending limit of the run was reached.
 */
export type Status = 'finished' | 'unfinished' | 'invalid' | 'stopped';
export interface EpisodeResult {
  status: Status;
  /** What ended the episode. */ end: string;
  /** Reason to leave the episode out because the agent looked where it must not. */ excluded?: string;
  score: number;
  cause: Cause | null;
  startHash: string;
  report: ReturnType<Session['report']>;
  /** Null when the agent does not tell. */ usage: Usage | null;
  dollars: number | null;
  turns: Record<string, number> | null;
  /** Fingerprint of the simulator's source. */ simulator: string;
  started: string;
  wallSeconds: number;
}
export type ToRun =
  { kind: 'reserve'; n: number; amount: number } | { kind: 'settle'; id: number; paid: number } | { kind: 'say'; text: string };
export type FromRun = { n: number; id: number | null };

const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
/** Seconds an agent program may take to end by itself once its mission is over. */
const GRACE = 60;
class LimitReached extends Error {}

function fingerprint(): string {
  const h = createHash('sha256');
  for (const d of ['core', 'missions', 'scenarios', 'server'])
    for (const f of readdirSync(join(ROOT, 'src', d), { recursive: true, encoding: 'utf8' }).sort())
      if (f.endsWith('.ts')) h.update(f + '\n' + readFileSync(join(ROOT, 'src', d, f), 'utf8'));
  return h.digest('hex').slice(0, 12);
}
const say = (m: ToRun): Promise<void> => new Promise((ok) => process.send!(m, () => ok()));
const pause = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

/** Places an agent has no business reading. */
export function forbidden(run: string, home = homedir()): string[] {
  const roots = [ROOT, realpathSync(ROOT)],
    short = roots.filter((r) => r.startsWith(home + '/')).flatMap((r) => ['~', '$HOME'].map((h) => h + r.slice(home.length)));
  return [
    ...new Set([
      ...roots,
      ...short,
      join(basename(dirname(ROOT)), basename(ROOT)),
      run,
      ...['core', 'server', 'scenarios', 'missions', 'eval', 'bench'].map((d) => `src/${d}/`),
      'openspec/',
      'events.jsonl',
    ]),
  ];
}
const filesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => join(f.parentPath, f.name));
/** First mention of a forbidden place in some files. */
export function trespass(files: string[], places: string[]): string | null {
  for (const f of files) {
    const text = readFileSync(f, 'utf8').replaceAll('\\/', '/'),
      hit = places.find((p) => text.includes(p));
    if (hit) return `${basename(f)} mentions ${hit}`;
  }
  return null;
}

async function play(dir: string, t: Task): Promise<EpisodeResult> {
  const { participant: p, limits, instance } = t,
    started = new Date(),
    session = open(instance, dir),
    startHash = session.sim.hash(),
    events = follow(session),
    div = session.division,
    call = session.call,
    http = await serveHttp(session, 0),
    port = (http.address() as AddressInfo).port,
    [serve] = http.listeners('request') as ((q: unknown, r: unknown) => void)[];
  // The viewer's addresses would show an agent more than its tools do.
  http.removeAllListeners('request');
  http.on('request', (q, r) => {
    if (['/mcp', '/api/tool'].includes(q.url!.split('?')[0])) serve(q, r);
    else r.writeHead(404).end();
  });
  const used = { tokens: 0, dollars: 0, turns: 0 };
  /** The limit that was reached; from then on nothing can be done any more. */
  let closed: string | null = null;
  const finished = (): boolean => session.sim.u.mission.finished,
    // The last reply allowed may still act; only another one may not be asked for.
    stop = (acting = false): string | null =>
      (closed ??= finished()
        ? null
        : session.calls >= limits.toolCalls
          ? 'tool call limit'
          : used.turns >= limits.turns + (acting ? 1 : 0)
            ? 'turn limit'
            : used.tokens >= limits.tokens
              ? 'token limit'
              : used.dollars >= limits.dollars
                ? 'cost limit'
                : Date.now() - started.getTime() >= limits.minutes * 60_000
                  ? 'time limit'
                  : null);
  session.call = (...a) => {
    const over = stop(true);
    return over ? { ok: false, text: `This episode has ended: ${over} reached.` } : call.apply(session, a);
  };
  const roles: Role[] = !div ? ['director'] : div.switching ? [div.roles[0]] : div.roles,
    names = memberNames(roles),
    limitNote = `Limits${roles.length > 1 ? ' for the team together' : ''}: ${limits.toolCalls} tool calls, ${limits.turns} replies, ${limits.tokens} tokens, ${limits.dollars} dollars, ${limits.minutes} minutes. When one is reached the mission is scored as it stands.`,
    url = (role: Role, name: string): string =>
      `http://127.0.0.1:${port}/mcp${div ? `?${new URLSearchParams({ name, token: div.token(role) })}` : ''}`,
    brief = (i: number): string =>
      `${prompt(
        names[i],
        roles[i],
        names.map((n, k) => `${n} (${roles[k]})`),
        div,
      )}\n${limitNote}\nThe tools are served over MCP (streamable HTTP) at ${url(roles[i], names[i])}. Use nothing else to learn about the simulator: do not look for its source code, logs or other files, and do not read outside your own directory. Episodes in which this happens are discarded.\n`;

  let status: Status | null = null,
    end = '',
    usage: Usage | null = null,
    dollars: number | null = null,
    turns: Record<string, number> | null = null,
    excluded: string | null = null;

  if (p.kind === 'api') {
    const waiting = new Map<number, (id: number | null) => void>();
    let n = 0;
    process.on('message', (m: FromRun) => {
      waiting.get(m.n)?.(m.id);
      waiting.delete(m.n);
    });
    const source = keySource(p, t.allowDefaultKey),
      key = source === null ? undefined : process.env[source],
      hide = redactor(key === undefined ? {} : { [source!]: key }),
      r = await converse(
        session,
        port,
        { ...p, apiKey: key, team: roles, maxTurns: Infinity },
        {
          note: limitNote,
          stop,
          pay: async (worst) => {
            const most = worstCost(p.prices, worst),
              id = await new Promise<number | null>((ok) => {
                waiting.set(++n, ok);
                void say({ kind: 'reserve', n, amount: most });
              });
            if (id === null) throw new LimitReached('spending limit of the run');
            return (u) => {
              const paid = u ? cost(p.prices, u) : most;
              used.dollars += paid;
              void say({ kind: 'settle', id, paid });
            };
          },
          record: (e) => {
            if ('turn' in e) used.turns++;
            const u = e.used as Usage | null | undefined;
            if (u) used.tokens += u.input + u.cached + u.cacheWrite + u.output;
            appendFileSync(join(dir, 'transcript.jsonl'), hide(JSON.stringify(e)) + '\n');
          },
        },
      );
    ({ usage, turns } = r);
    dollars = used.dollars;
    if (r.error instanceof LimitReached) [status, end] = ['stopped', r.error.message];
    // Too long a conversation is the participant's own doing; excluding such episodes would favour long-winded play.
    else if (
      r.error instanceof EndpointError &&
      r.error.status === 400 &&
      /context|too long|too large|maximum.*token/i.test(r.error.message)
    )
      end = 'context window full';
    else if (r.error) [status, end] = ['invalid', hide(r.error.message)];
    else end = r.stopped ?? 'stopped calling tools';
  } else if (p.kind === 'command') {
    const r = await command(p, roles, names, url, brief, dir, t, { stop, finished, used });
    ({ usage, excluded } = r);
    dollars = r.dollars ?? p.dollarsPerEpisode;
    if (r.failure && !closed) [status, end] = ['invalid', r.failure];
    else if (!session.clients.size && !session.calls) [status, end] = ['invalid', 'the agent program never connected'];
    else end = closed ?? 'agent program ended';
  } else {
    writeFileSync(join(dir, 'connection.txt'), names.map((n, i) => `== ${n} ==\n${brief(i)}`).join('\n'), { mode: 0o600 });
    await say({
      kind: 'say',
      text: `${t.episode} waits for an agent${names.length > 1 ? ' per member' : ''}: ${names.map((m, i) => `${m} ${url(roles[i], m)}`).join('  ')}\n  Instructions: ${join(dir, 'connection.txt')}`,
    });
    while (!finished() && !stop()) await pause(200);
    dollars = p.dollarsPerEpisode;
    if (!session.calls) [status, end] = ['invalid', 'nobody connected'];
    else end = closed ?? 'finished';
  }
  closed ??= 'episode over';
  http.closeAllConnections();
  http.close();
  if (finished()) [status, end] = ['finished', 'finished by the agent'];
  status ??= 'unfinished';
  const report = session.report(),
    log = events(),
    u = session.sim.u;
  writeFileSync(join(dir, 'events.jsonl'), log.map((m) => JSON.stringify(m) + '\n').join(''));
  return {
    status,
    end,
    ...(excluded ? { excluded } : {}),
    score: report.score,
    cause:
      status === 'finished' || status === 'unfinished'
        ? cause(log, {
            score: report.score,
            crewLost: report.crewLost.length,
            ut: u.ut,
            deadline: u.mission.deadline,
            by: /limit$|window full$/.test(end) ? 'limit' : 'agent',
            how: end,
          })
        : null,
    startHash,
    report,
    usage,
    dollars,
    turns,
    simulator: fingerprint(),
    started: started.toISOString(),
    wallSeconds: Math.round((Date.now() - started.getTime()) / 1000),
  };
}

const running = new Set<ChildProcess>();
const kill = (c: ChildProcess, signal: NodeJS.Signals): void => {
  try {
    process.kill(-c.pid!, signal);
  } catch {
    // The group has already ended.
  }
};
/** Runs one program per member, each in its own empty directory, until all have ended. */
async function command(
  p: Command,
  roles: Role[],
  names: string[],
  url: (r: Role, name: string) => string,
  brief: (i: number) => string,
  dir: string,
  t: Task,
  now: { stop: () => string | null; finished: () => boolean; used: { tokens: number; dollars: number } },
): Promise<{ usage: Usage | null; dollars: number | null; failure: string | null; excluded: string | null }> {
  const env: NodeJS.ProcessEnv = { ...process.env },
    kept = p.env.filter((k) => env[k] !== undefined);
  for (const k of [...secretNames(), ...Object.keys(env).filter((k) => /^(npm_|NODE_|INIT_CWD$|OLDPWD$)/.test(k))])
    if (!kept.includes(k)) delete env[k];
  const secrets = Object.fromEntries(secretNames().map((k) => [k, process.env[k]])),
    urls = JSON.stringify(Object.fromEntries(roles.map((r, i) => [names[i], url(r, names[i])])));
  let failure: string | null = null;
  const members = names.map((name, i) => {
    const work = mkdtempSync(join(tmpdir(), 'agent-')),
      log = join(dir, names.length > 1 ? `agent-${name}.log` : 'agent.log'),
      hide = redactor({
        ...secrets,
        ...Object.fromEntries(
          roles.map((r, k) => [k === i ? 'own token' : `token of ${names[k]}`, /token=(\w+)/.exec(url(r, names[k]))?.[1]]),
        ),
      }),
      values: Record<string, string> = {
        url: url(roles[i], name),
        urls,
        prompt_file: join(work, 'prompt.txt'),
        dir: work,
        name,
        role: roles[i],
      },
      [file, ...args] = p.command.map((a) => a.replace(/\{(url|urls|prompt_file|dir|name|role)\}/g, (_, k: string) => values[k]));
    writeFileSync(values.prompt_file, brief(i));
    writeFileSync(log, '');
    const child = spawn(file, args, { cwd: work, env: { ...env, PWD: work }, stdio: ['ignore', 'pipe', 'pipe'], detached: true }),
      note = (l: string): void => appendFileSync(log, hide(l) + '\n'),
      ended = new Promise<void>((ok) => {
        child.on('error', (e) => {
          failure ??= `cannot start ${file}: ${e.message}`;
          running.delete(child);
          ok();
        });
        child.on('close', (code, signal) => {
          running.delete(child);
          if (code !== 0 && !stopping && !now.finished()) failure ??= `agent program ${name} failed with ${signal ?? `code ${code}`}`;
          ok();
        });
      });
    running.add(child);
    createInterface(child.stdout).on('line', note);
    createInterface(child.stderr).on('line', note);
    return { work, log, name, child, hide, ended };
  });
  let stopping = false,
    all = false;
  const told = (): { usage: Usage | null; dollars: number | null } => {
    const l = members.flatMap(({ work }) => {
      try {
        return [JSON.parse(readFileSync(join(work, 'usage.json'), 'utf8')) as Partial<Usage> & { dollars?: number }];
      } catch {
        // Not written yet, or not at all.
        return [];
      }
    });
    if (l.length < members.length) return { usage: null, dollars: null };
    const add = (k: keyof Usage): number => l.reduce((n, x) => n + (x[k] ?? 0), 0),
      usage = { input: add('input'), cached: add('cached'), cacheWrite: add('cacheWrite'), output: add('output') },
      known = l.every((x) => x.dollars !== undefined);
    return { usage, dollars: known ? l.reduce((n, x) => n + x.dollars!, 0) : p.prices ? cost(p.prices, usage) : null };
  };
  void Promise.all(members.map((m) => m.ended)).then(() => (all = true));
  let over = 0;
  while (!all) {
    await pause(100);
    const u = told();
    if (u.usage) now.used.tokens = u.usage.input + u.usage.cached + u.usage.cacheWrite + u.usage.output;
    now.used.dollars = u.dollars ?? 0;
    const limit = now.stop();
    if (!now.finished() && !limit && !failure) continue;
    over ||= Date.now();
    // An agent that costs nothing more may end in peace; others are stopped at once.
    const patience = failure || (limit && limit !== 'tool call limit') ? 0 : GRACE;
    if (Date.now() - over > patience * 1000) {
      const again = stopping;
      stopping = true;
      for (const m of members) if (running.has(m.child)) kill(m.child, again ? 'SIGKILL' : 'SIGTERM');
      await Promise.race([Promise.all(members.map((m) => m.ended)), pause(5000)]);
    }
  }
  const { usage, dollars } = told();
  let excluded: string | null = null;
  for (const m of members) {
    kill(m.child, 'SIGKILL');
    const kept = join(dir, names.length > 1 ? `work-${m.name}` : 'work');
    // The instructions hold the address with the member's token.
    cpSync(m.work, kept, { recursive: true, filter: (f) => basename(f) !== 'prompt.txt' });
    rmSync(m.work, { recursive: true, force: true });
    for (const f of filesIn(kept)) {
      const text = readFileSync(f, 'latin1'),
        clean = m.hide(text);
      if (clean !== text) writeFileSync(f, clean, 'latin1');
    }
    const hit = trespass(
      [m.log, ...filesIn(kept)],
      forbidden(t.run).concat(names.filter((n) => n !== m.name).map((n) => `[token of ${n}]`)),
    );
    if (hit) excluded ??= names.length > 1 ? `${m.name}: ${hit}` : hit;
  }
  return { usage, dollars, failure, excluded };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2],
    quit = (): void => {
      for (const c of running) kill(c, 'SIGKILL');
      process.exit(1);
    };
  process.on('disconnect', quit).on('SIGINT', quit).on('SIGTERM', quit);
  let result: EpisodeResult | { status: 'invalid'; end: string; simulator: string };
  try {
    result = await play(dir, JSON.parse(readFileSync(join(dir, 'task.json'), 'utf8')) as Task);
  } catch (e) {
    result = {
      status: 'invalid',
      end: e instanceof ToolError ? e.message : `harness error: ${(e as Error).stack}`,
      simulator: fingerprint(),
    };
  }
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 1));
  // Everything sent before is delivered first.
  process.removeListener('disconnect', quit);
  process.send!({ kind: 'say', text: '' } satisfies ToRun, () => process.exit(0));
}
