import { readdirSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimEvent } from '../core/types.ts';
import { type Client, type LogLine, type RealismName, Session } from '../server/session.ts';
import { REFERENCE, runReference } from './reference.ts';

export interface SplitResult {
  same: boolean;
  /** First call after which the two flights differ. */ at: string | null;
  /** Every event was reported once, at the same time, in both flights. */ events: boolean;
}
type Header = { mission: string; assist: 'full'; seed: number; realism: RealismName };

/** Seeded numbers in 0..1 for random cuts. */
const dice = (seed: number): (() => number) => {
  let x = seed * 48271 + 11;
  return () => (x = (x * 48271) % 2147483647) / 2147483647;
};

/**
 * Repeats a log with every advance cut into pieces that keep its own stop conditions, and compares states after each call.
 * `piece` is the length in seconds, or 'random' for seeded cuts. Long spans use at most `cap` pieces. With `near`, only
 * the first and last `near` seconds of a span are cut finely.
 */
export function compareSplit(lines: string[], piece: number | 'random', cap = 300, near = Infinity): SplitResult {
  const [head, ...calls] = lines.map((l) => JSON.parse(l)) as [Header, ...LogLine[]],
    told: SimEvent[][] = [[], []],
    make = (k: number): Session => {
      const s = new Session({ mission: head.mission, assist: head.assist, seed: head.seed, realism: head.realism }),
        fly = s.sim.advance.bind(s.sim);
      s.sim.advance = (...a) => {
        const r = fly(...a);
        told[k].push(...r.events);
        return r;
      };
      return s;
    },
    A = make(0),
    B = make(1),
    rnd = dice(head.seed);
  let at: string | null = null;
  for (const l of calls) {
    if (!l.tool || l.tool === 'start_mission') continue;
    const who = (): Client => ({ name: l.from, role: l.role, calls: 0, errors: 0, seen: 0, online: true }),
      t0 = A.sim.u.ut,
      args = l.args as { seconds?: number };
    A.call(l.tool, l.args, who());
    if (l.tool === 'advance' && l.ok) {
      const span = A.sim.u.ut - t0,
        limit = t0 + (args.seconds ?? 86400);
      for (;;) {
        const now = B.sim.u.ut,
          left = limit - now,
          edge = Math.min(now - t0, t0 + span - now);
        if (left < 1e-6) break;
        let step = piece === 'random' ? Math.max(0.01, (rnd() ** 3 * span) / 4) : Math.max(piece, near === Infinity ? span / cap : 0);
        // Between the ends of a long span one large piece is enough.
        if (edge > near) step = Math.max(step, t0 + span - near - now);
        const r = B.call('advance', { ...args, seconds: Math.min(step, left) }, who());
        if (!r.ok || (r.data as { reason: string }).reason !== 'time elapsed') break;
      }
    } else B.call(l.tool, l.args, who());
    if (at === null && A.sim.hash() !== B.sim.hash()) {
      at = `call ${l.n} ${l.tool} ${JSON.stringify(l.args).slice(0, 100)} at UT ${t0.toFixed(1)}`;
      break;
    }
  }
  const text = (l: SimEvent[]): string => JSON.stringify(l.map((e) => [e.ut, e.type, e.msg]));
  return { same: at === null, at, events: text(told[0]) === text(told[1]) };
}

/** Log lines of a reference flight. */
export function referenceLog(id: string, realism: RealismName, seed = 1): string[] {
  const dir = mkdtempSync(join(tmpdir(), 'fp-split-'));
  try {
    runReference(id, seed, dir, realism);
    return readFileSync(
      join(
        dir,
        readdirSync(dir).find((f) => f.endsWith('.jsonl'))!,
      ),
      'utf8',
    )
      .trim()
      .split('\n')
      .filter((l) => !l.startsWith('{"report"'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Gate A: every reference flight in both modes, whole flights and windows around every command and event. */
export function gateA(ids = Object.keys(REFERENCE), modes: RealismName[] = ['classic', 'realistic']): boolean {
  let ok = true;
  for (const mode of modes)
    for (const id of ids) {
      const log = referenceLog(id, mode),
        out: string[] = [];
      for (const [name, r] of [
        ['37 s', () => compareSplit(log, 37)],
        ['600 s', () => compareSplit(log, 600)],
        ['7.3 s near', () => compareSplit(log, 7.3, Infinity, 150)],
        ['1 s near', () => compareSplit(log, 1, Infinity, 25)],
        ['random', () => compareSplit(log, 'random')],
      ] as const) {
        const x = r();
        if (!x.same || !x.events) {
          ok = false;
          out.push(`${name}: ${x.same ? 'events differ' : 'differs at ' + x.at}`);
        }
      }
      console.log(`${out.length ? 'FAIL' : 'PASS'} ${mode.padEnd(9)} ${id.padEnd(14)} ${out.join(' | ')}`);
    }
  return ok;
}
if (process.argv[1]?.endsWith('splits.ts'))
  process.exitCode = gateA(
    process.argv[2] && process.argv[2] !== 'all' ? process.argv[2].split(',') : undefined,
    process.argv[3] ? [process.argv[3] as RealismName] : undefined,
  )
    ? 0
    : 1;
