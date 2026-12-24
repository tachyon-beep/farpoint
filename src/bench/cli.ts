import { accessSync, constants, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Chat, type Usage } from '../eval/runner.ts';
import { type Api, cost, keySource, loadParticipant, type Participant, redactor, worstCost } from './participant.ts';
import { Ledger } from './ledger.ts';
import { analyse, htmlReport, textReport } from './report.ts';
import { runSuite } from './run.ts';
import { episodeOf, loadSuite, parseSuite, readJson, refusal, replacement, type Suite } from './suite.ts';

const HELP = `farpoint bench <command>

  check <suite.json>    Prepare every instance and suggest other seeds where one is not offered
                        [--write] puts them into the file, [--level <family>=<1-5>] changes levels first
  doctor                Check --participant <file> without using the network; [--ping] makes one small paid request
  plan <suite.json>     Number of episodes and likely cost for each --participant <file>
  run <suite.json>      Play the suite: --participant <file> (repeatable) [--out bench/runs/<suite>] [--parallel 4]
                        Repeating the command continues where it stopped. [--max-dollars 200] limits the spending of
                        this run and all others in the same parent directory together.
  report <directory>    Results as text and as report.html in the same directory

Keys come from the variable named in the participant file, FARPOINT_API_KEY by default. --allow-default-key also
permits ANTHROPIC_API_KEY and OPENAI_API_KEY.
`;
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

function check(file: string, write: boolean, levels: string[]): number {
  const suite = loadSuite(file),
    raw = readJson(file) as { instances: { seed: number; level?: number }[] },
    used = new Set(suite.instances.map((i) => i.seed)),
    moved = new Map<number, number>();
  for (const l of levels) {
    const [family, level] = l.split('='),
      hit = suite.instances.flatMap((i, n) => (i.mission === family ? [n] : []));
    if (!hit.length || !/^[1-5]$/.test(level ?? '')) throw new Error(`--level ${l}: expected <family>=<1-5> with a family of this suite.`);
    for (const n of hit) suite.instances[n].level = raw.instances[n].level = Number(level);
  }
  let bad = 0;
  suite.instances.forEach((i, n) => {
    const known = moved.get(i.seed);
    if (known !== undefined) {
      raw.instances[n].seed = known;
      return;
    }
    let why: string | null;
    try {
      why = refusal(i);
    } catch (e) {
      why = `error: ${(e as Error).message}`;
    }
    // Nothing else about a held-out instance may be seen before it is played.
    if (why && i.purpose === 'held-out' && !why.startsWith('No mission')) why = 'not offered';
    if (!why) {
      console.log(`${episodeOf(i)}: offered`);
      return;
    }
    const other = why.startsWith('No mission') ? null : replacement(i, used);
    console.log(`${episodeOf(i)}: ${why}${other === null ? '' : `. Use seed ${other}.`}`);
    if (other === null || !write) bad++;
    if (other === null) return;
    used.add(other);
    moved.set(i.seed, other);
    raw.instances[n].seed = other;
  });
  if (write) {
    parseSuite(raw, file);
    writeFileSync(file, JSON.stringify(raw, null, 2) + '\n');
    console.log(`Written: ${file}`);
  }
  return bad ? 1 : 0;
}
function findProgram(name: string): boolean {
  const at = isAbsolute(name) || name.includes('/') ? [name] : (process.env.PATH ?? '').split(delimiter).map((d) => join(d, name));
  return at.some((f) => {
    try {
      accessSync(f, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}
async function doctor(p: Participant, allow: boolean, ping: boolean): Promise<number> {
  console.log(`${p.id}: settings are valid (${p.kind}).`);
  if (p.kind === 'external') {
    console.log('An agent connects from outside; nothing else to check.');
    return 0;
  }
  if (p.kind === 'command') {
    const ok = findProgram(p.command[0]),
      unset = p.env.filter((k) => !process.env[k]);
    console.log(`Program ${p.command[0]}: ${ok ? 'found' : 'NOT FOUND'}.`);
    if (unset.length) console.log(`Not set: ${unset.join(', ')}.`);
    if (!p.command.some((a) => /\{urls?\}|\{prompt_file\}/.test(a)))
      console.log('Warning: the command uses neither {url} nor {prompt_file}, so the agent cannot find the mission.');
    if (ping) console.log('--ping applies to API participants only.');
    return ok && !unset.length ? 0 : 1;
  }
  const source = keySource(p, allow);
  console.log(source === null ? 'No key needed.' : `Key: ${source} is set.`);
  if (!ping) {
    console.log('No request was made. Add --ping to try one.');
    return 0;
  }
  const key = source === null ? undefined : process.env[source];
  let used: Usage | null = null,
    most = 0;
  try {
    const chat = new Chat(
      { ...p, apiKey: key, team: ['director'], maxTurns: 1 },
      'You are testing a connection.',
      [{ name: 'hello', description: 'Say hello.', inputSchema: { type: 'object', properties: {} } }],
      async (worst) => {
        most += worstCost(p.prices, worst);
        return (u) => (used = u);
      },
    );
    chat.user('Call the tool hello once.');
    const r = await chat.next(),
      u = used as Usage | null;
    console.log(`Reply received${r.calls.some((c) => c.name === 'hello') ? ' and the tool was called' : ', but the tool was NOT called'}.`);
    console.log(
      u
        ? `Used ${u.input} input, ${u.cached} cached, ${u.cacheWrite} cache write, ${u.output} output tokens: ${cost(p.prices, u).toFixed(6)} dollars.`
        : `The endpoint reports no token use; every request will be counted at its largest possible cost (this one ${most.toFixed(4)} dollars).`,
    );
    return 0;
  } catch (e) {
    console.log(redactor(source === null ? {} : { [source]: key })(`Failed: ${(e as Error).message}`));
    return 1;
  }
}

/** Assumed play for cost estimates, in tokens: opening with tools, new input and output per reply. */
const PLAY = { low: { turns: 40, open: 9000, fresh: 1200, out: 300 }, high: { turns: Infinity, open: 9000, fresh: 2500, out: 1200 } };
function guess(p: Api, l: Suite['limits'], a: (typeof PLAY)['low']): number {
  let dollars = 0,
    tokens = 0,
    size = 0,
    fresh = a.open;
  for (let t = 0; t < Math.min(a.turns, l.turns) && dollars < l.dollars && tokens < l.tokens; t++) {
    dollars += cost(p.prices, { input: 0, cached: size, cacheWrite: fresh, output: a.out });
    tokens += size + fresh + a.out;
    size = Math.min(size + fresh + a.out, p.contextChars / 3);
    fresh = a.fresh;
  }
  return dollars;
}
function plan(suite: Suite, l: Participant[], max: number): number {
  const n = suite.instances.length * suite.repeats;
  let low = 0,
    high = 0;
  console.log(`Suite ${suite.name}: ${suite.instances.length} instances x ${suite.repeats} = ${n} episodes for each participant.`);
  for (const p of l) {
    const [a, b] =
      p.kind === 'api' ? [guess(p, suite.limits, PLAY.low), guess(p, suite.limits, PLAY.high)] : [p.dollarsPerEpisode, p.dollarsPerEpisode];
    low += a * n;
    high += b * n;
    console.log(
      `  ${p.id}: ${p.kind === 'api' ? `${(a * n).toFixed(2)} to ${(b * n).toFixed(2)} dollars (${a.toFixed(2)} to ${b.toFixed(2)} each)` : `at most ${(b * n).toFixed(2)} dollars, as declared`}`,
    );
  }
  console.log(`Total: ${n * l.length} episodes, ${low.toFixed(2)} to ${high.toFixed(2)} dollars. Limit of a run: ${max} dollars.`);
  console.log(
    `Assumed: from ${PLAY.low.turns} replies with ${PLAY.low.fresh} new input and ${PLAY.low.out} output tokens each, up to the suite's limits with ${PLAY.high.fresh} and ${PLAY.high.out}; earlier input read from the cache. Not a promise; the run stops at its limit.`,
  );
  if (high > max) console.log(low > max ? 'The limit will stop this run early.' : 'The limit may stop this run early.');
  return 0;
}

/** Spending recorded by the other runs in the same parent directory. */
function spentBeside(out: string): number {
  const parent = dirname(out);
  if (!existsSync(parent)) return 0;
  return readdirSync(parent)
    .map((d) => join(parent, d))
    .filter((d) => d !== out && existsSync(join(d, 'spending.jsonl')))
    .reduce((n, d) => n + new Ledger(join(d, 'spending.jsonl')).total, 0);
}
/** Runs a bench command and returns the exit code. */
export async function bench(args: string[]): Promise<number> {
  try {
    const {
        values: o,
        positionals: [cmd, file],
      } = parseArgs({
        args,
        allowPositionals: true,
        options: {
          participant: { type: 'string', multiple: true },
          out: { type: 'string' },
          parallel: { type: 'string' },
          'max-dollars': { type: 'string' },
          'allow-default-key': { type: 'boolean' },
          ping: { type: 'boolean' },
          write: { type: 'boolean' },
          level: { type: 'string', multiple: true },
          help: { type: 'boolean', short: 'h' },
        },
      }),
      number = (v: string | undefined, d: number, name: string, ok: (n: number) => boolean): number => {
        const n = v === undefined ? d : Number(v);
        if (!ok(n)) throw new Error(`--${name} ${v} is not allowed.`);
        return n;
      },
      max = number(o['max-dollars'], 200, 'max-dollars', (n) => n >= 0),
      allow = !!o['allow-default-key'],
      need = (): string => {
        if (!file) throw new Error(`bench ${cmd} needs a ${cmd === 'report' ? 'run directory' : 'suite file'}.`);
        return file;
      },
      who = (): Participant[] => {
        if (!o.participant?.length) throw new Error(`bench ${cmd} needs --participant <file>.`);
        return o.participant.map(loadParticipant);
      };
    switch (o.help ? 'help' : cmd) {
      case 'check':
        return check(need(), !!o.write, o.level ?? []);
      case 'doctor': {
        let bad = 0;
        for (const p of who()) bad |= await doctor(p, allow, !!o.ping);
        return bad;
      }
      case 'plan':
        return plan(loadSuite(need()), who(), max);
      case 'run': {
        const suite = loadSuite(need()),
          out = resolve(o.out ?? join(ROOT, 'bench', 'runs', suite.name)),
          elsewhere = spentBeside(out);
        if (elsewhere > 0)
          console.log(
            `Other runs in ${dirname(out)} have spent ${elsewhere.toFixed(2)} dollars; ${Math.max(0, max - elsewhere).toFixed(2)} remain.`,
          );
        const r = await runSuite({
          suite,
          participants: who(),
          out,
          parallel: number(o.parallel, 4, 'parallel', (n) => Number.isInteger(n) && n > 0),
          maxDollars: Math.max(0, max - elsewhere),
          allowDefaultKey: allow,
          log: (l) => console.log(l),
        });
        console.log(`Played ${r.played}, already done ${r.skipped}, spent ${r.spent.toFixed(2)} dollars.`);
        if (r.halted) console.log(`Stopped: ${r.halted}. The same command continues the run.`);
        console.log(`Report: farpoint bench report ${relative(process.cwd(), out) || '.'}`);
        return r.halted ? 1 : 0;
      }
      case 'report': {
        const a = analyse(need()),
          html = join(file, 'report.html');
        writeFileSync(html, htmlReport(a));
        process.stdout.write(textReport(a) + `\nHTML: ${html}\n`);
        return 0;
      }
      default:
        process.stdout.write(HELP);
        return cmd && cmd !== 'help' && !o.help ? 2 : 0;
    }
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}
