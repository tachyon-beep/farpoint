import { type ChildProcess, fork } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EpisodeResult, FromRun, Task, ToRun } from './episode.ts';
import { Ledger } from './ledger.ts';
import { keySource, type Participant } from './participant.ts';
import { episodeOf, type Instance, type Suite } from './suite.ts';

const ENTRY = fileURLToPath(new URL('./episode.ts', import.meta.url));
/** Invalid episodes in a row after which a participant is given up until the next run. */
const PATIENCE = 3;

export interface Manifest {
  suite: Suite;
  participants: Participant[];
}
export interface Slot {
  /** Path of the episode below the run directory. */ name: string;
  participant: Participant;
  instance: Instance;
  repeat: number;
  /** Results of the attempts in order; null where one was cut off. */ attempts: (
    EpisodeResult | { status: 'invalid'; end: string } | null
  )[];
}
export interface RunRequest extends Manifest {
  out: string;
  parallel: number;
  maxDollars: number;
  allowDefaultKey: boolean;
  log: (line: string) => void;
}

const slotName = (p: Participant, i: Instance, repeat: number): string => join('episodes', p.id, `${episodeOf(i)}-r${repeat}`);
/** All episodes of a run with what is known of them. Those of one instance follow each other. */
export function slots(out: string, m: Manifest): Slot[] {
  const list: Slot[] = [];
  for (let repeat = 1; repeat <= m.suite.repeats; repeat++)
    for (const instance of m.suite.instances)
      for (const participant of m.participants) {
        const name = slotName(participant, instance, repeat),
          dir = join(out, name),
          n = existsSync(dir) ? readdirSync(dir).length : 0;
        list.push({
          name,
          participant,
          instance,
          repeat,
          attempts: Array.from({ length: n }, (_, k) => {
            const f = join(dir, `attempt-${k + 1}`, 'result.json');
            return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
          }),
        });
      }
  return list;
}
export const readManifest = (out: string): Manifest => {
  const f = join(out, 'run.json');
  if (!existsSync(f)) throw new Error(`${out} holds no run.`);
  return JSON.parse(readFileSync(f, 'utf8')) as Manifest;
};
/** The result that counts: the last attempt unless it was invalid, stopped or cut off. */
export function counted(s: Slot): EpisodeResult | null {
  const r = s.attempts.at(-1);
  return r?.status === 'finished' || r?.status === 'unfinished' ? r : null;
}

/** Opens a run directory, or continues one with the same suite. Participants may be added later. */
function enter(r: RunRequest): Manifest {
  mkdirSync(r.out, { recursive: true });
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  let m: Manifest = { suite: r.suite, participants: r.participants };
  if (existsSync(join(r.out, 'run.json'))) {
    const old = readManifest(r.out);
    if (!same(old.suite, r.suite))
      throw new Error(`${r.out} was started with a different version of suite ${old.suite.name}. Use another --out.`);
    for (const p of r.participants) {
      const q = old.participants.find((x) => x.id === p.id);
      if (q && !same(q, p))
        throw new Error(`${r.out} was started with different settings for participant ${p.id}. Use another id or --out.`);
    }
    m = {
      suite: old.suite,
      participants: [...old.participants, ...r.participants.filter((p) => !old.participants.some((q) => q.id === p.id))],
    };
  }
  writeFileSync(join(r.out, 'run.json'), JSON.stringify(m, null, 1));
  return m;
}
/** Keeps two runs from sharing a directory. */
function lock(out: string): () => void {
  const f = join(out, 'run.lock');
  if (existsSync(f)) {
    const pid = Number(readFileSync(f, 'utf8'));
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    if (alive) throw new Error(`${out} is in use by process ${pid}.`);
    rmSync(f);
  }
  writeFileSync(f, String(process.pid), { flag: 'wx' });
  return () => rmSync(f, { force: true });
}

export interface Outcome {
  played: number;
  skipped: number;
  /** Why the run ended before all episodes were played, or null. */ halted: string | null;
  spent: number;
}
/** Plays every episode that has no result yet. */
export async function runSuite(req: RunRequest): Promise<Outcome> {
  const out = resolve(req.out),
    ids = req.participants.map((p) => p.id);
  if (new Set(ids).size < ids.length) throw new Error('Participants need different ids.');
  for (const p of req.participants) if (p.kind === 'api') keySource(p, req.allowDefaultKey);
  mkdirSync(out, { recursive: true });
  const unlock = lock(out),
    children = new Set<ChildProcess>();
  let halted: string | null = null;
  const end = (): void => {
    halted ??= 'interrupted';
    for (const c of children) c.kill('SIGTERM');
  };
  process.on('SIGINT', end).on('SIGTERM', end);
  try {
    const m = enter({ ...req, out }),
      ledger = new Ledger(join(out, 'spending.jsonl'), req.maxDollars),
      all = slots(out, m).filter((s) => ids.includes(s.participant.id)),
      todo = all.filter((s) => !counted(s)),
      failing = new Map<string, number>(),
      limit = `the spending limit of ${req.maxDollars} dollars`;
    let played = 0;

    const episode = async (s: Slot): Promise<void> => {
      const p = s.participant,
        dir = join(out, s.name, `attempt-${s.attempts.length + 1}`),
        name = join(s.name, `attempt-${s.attempts.length + 1}`),
        task: Task = {
          episode: s.name,
          participant: p,
          instance: s.instance,
          limits: m.suite.limits,
          allowDefaultKey: req.allowDefaultKey,
          run: out,
        };
      let whole: number | null = null;
      if (p.kind !== 'api' && p.dollarsPerEpisode > 0) {
        whole = ledger.reserve(name, p.dollarsPerEpisode);
        if (whole === null) {
          halted ??= limit;
          return;
        }
      }
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'task.json'), JSON.stringify(task, null, 1));
      const notes = openSync(join(dir, 'process.log'), 'w'),
        child = fork(ENTRY, [dir], { stdio: ['ignore', notes, notes, 'ipc'] });
      children.add(child);
      child.on('message', (x: ToRun) => {
        if (x.kind === 'reserve') {
          const id = ledger.reserve(name, x.amount);
          if (id === null) halted ??= limit;
          // The episode may have died while its question was on the way.
          child.send({ n: x.n, id } satisfies FromRun, () => undefined);
        } else if (x.kind === 'settle') ledger.settle(x.id, x.paid);
        else if (x.text) req.log(x.text);
      });
      const code = await new Promise((ok) => child.on('close', (c, signal) => ok(signal ?? c)));
      children.delete(child);
      closeSync(notes);
      const f = join(dir, 'result.json');
      if (!existsSync(f)) {
        // Cut off by us: the attempt stays without a result and is counted as interrupted.
        if (halted === 'interrupted') return;
        writeFileSync(f, JSON.stringify({ status: 'invalid', end: `episode process died (${code})` }));
      }
      const r = JSON.parse(readFileSync(f, 'utf8')) as EpisodeResult;
      s.attempts.push(r);
      if (whole !== null && r.dollars !== null && r.dollars !== undefined) ledger.settle(whole, r.dollars);
      failing.set(p.id, r.status === 'invalid' ? (failing.get(p.id) ?? 0) + 1 : 0);
      if (counted(s)) played++;
      req.log(
        `${s.name.replace(/^episodes\//, '')}: ${r.status}${r.score === undefined ? '' : `, score ${r.score}`} (${r.end.split('\n')[0]})${r.excluded ? `, excluded: ${r.excluded}` : ''}  [spent ${ledger.total.toFixed(2)}]`,
      );
    };
    const worker = async (): Promise<void> => {
      for (let s = todo.shift(); s && !halted; s = todo.shift()) {
        if ((failing.get(s.participant.id) ?? 0) < PATIENCE) await episode(s);
      }
    };
    await Promise.all(Array.from({ length: req.parallel }, worker));
    for (const [id, n] of failing) if (n >= PATIENCE) halted ??= `participant ${id} failed ${n} times in a row`;
    return { played, skipped: all.length - all.filter((s) => !counted(s)).length - played, halted, spent: ledger.total };
  } finally {
    process.off('SIGINT', end).off('SIGTERM', end);
    unlock();
  }
}
