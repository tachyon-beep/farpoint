/**
 * Flies published benchmark flights again on the very version of the simulator they were flown on, and compares every
 * state hash and score. Run with: npm run audit [-- screen|rescreen|final|teams]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import type { ReplayResult } from '../src/server/replay.ts';
import { scores } from './charts.ts';

/** Commit whose simulator flew each run. */
const FLOWN_ON: Record<string, string> = { screen: '3633ec4', rescreen: '1d5e488', final: '24c183b', teams: '24c183b' };
interface Flight {
  run: string;
  participant: string;
  flight: string;
  score: number;
  log: string;
}

const run = process.argv[2] ?? 'final',
  commit = FLOWN_ON[run];
if (!commit) throw new Error(`Runs: ${Object.keys(FLOWN_ON).join(', ')}.`);
const root = fileURLToPath(new URL('../', import.meta.url)),
  // Inside the repository, so that the old version finds the installed packages.
  old = `${root}.audit-${commit}`,
  git = (...a: string[]): void => void execFileSync('git', a, { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] });
if (!existsSync(old)) git('worktree', 'add', '--detach', old, commit);
let good = 0;
try {
  const { replay } = (await import(`${old}/src/server/replay.ts`)) as { replay: (file: string) => ReplayResult },
    all = gunzipSync(readFileSync(new URL('../bench/data/2026-12-logs.jsonl.gz', import.meta.url)))
      .toString()
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as Flight)
      .filter((f) => f.run === run),
    listed = scores().filter((r) => r.run === run),
    file = `${old}/flight.jsonl`;
  for (const f of all) {
    writeFileSync(file, f.log);
    const r = replay(file),
      score = r.session.report().score,
      row = listed.find(
        (x) =>
          x.participant === f.participant &&
          f.flight === `${x.family}-l${x.level}-s${x.seed}${x.arrangement === 'solo' ? '' : '-' + x.arrangement}`,
      ),
      ok = r.match && score === row?.score;
    if (ok) good++;
    console.log(
      `${ok ? 'ok  ' : 'FAIL'} ${f.participant.padEnd(14)} ${f.flight.padEnd(28)} ${r.calls} calls, score ${score}${ok ? '' : `, published ${row?.score}`}`,
    );
  }
  console.log(`${good} of ${all.length} flights match their logs and the published scores (simulator ${commit}).`);
  if (good < all.length || all.length !== listed.length) process.exitCode = 1;
} finally {
  git('worktree', 'remove', '--force', old);
  rmSync(old, { recursive: true, force: true });
}
