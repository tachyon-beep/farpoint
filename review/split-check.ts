/**
 * The repository's fairness gate (src/eval/splits.ts, "results do not depend on how often a caller checks in") is only run
 * on the 24 fixed missions in classic and realistic mode; its Session is opened without level or world, so it cannot take a
 * generated scenario. This is the same comparison for benchmark flights: each published log is flown twice on the present
 * simulator, once as logged and once with every `advance` cut into pieces, and the state hashes are compared after each call.
 * Run: node review/split-check.ts [run=final] [participant=gpt-6.2-sol] [per family=2] [piece seconds=37]
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { type Client, type LogLine, Session } from '../src/server/session.ts';

const [run = 'final', who = 'gpt-6.2-sol', each = '2', piece = '37'] = process.argv.slice(2),
  flights = gunzipSync(readFileSync(new URL('../bench/data/2026-12-logs.jsonl.gz', import.meta.url)))
    .toString()
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { run: string; participant: string; flight: string; log: string })
    .filter((f) => f.run === run && f.participant === who),
  seen: Record<string, number> = {};
let same = 0,
  n = 0;
for (const f of flights) {
  const family = f.flight.split('-')[0];
  if ((seen[family] = (seen[family] ?? 0) + 1) > Number(each)) continue;
  const [head, ...calls] = f.log.trim().split('\n').map((l) => JSON.parse(l)) as [any, ...LogLine[]],
    make = (): Session =>
      new Session({ mission: head.mission, assist: head.assist, seed: head.seed, realism: head.realism, level: head.level, world: head.world }),
    A = make(),
    B = make();
  let at: string | null = null;
  for (const l of calls) {
    if (!l.tool || l.tool === 'start_mission') continue;
    const c = (): Client => ({ name: l.from, role: l.role, calls: 0, errors: 0, seen: 0, online: true }),
      t0 = A.sim.u.ut,
      args = l.args as { seconds?: number };
    A.call(l.tool, l.args, c());
    if (l.tool === 'advance' && l.ok) {
      const span = A.sim.u.ut - t0,
        limit = t0 + (args.seconds ?? 86400);
      for (;;) {
        const left = limit - B.sim.u.ut;
        if (left < 1e-6) break;
        const r = B.call('advance', { ...args, seconds: Math.min(Math.max(Number(piece), span / 300), left) }, c());
        if (!r.ok || (r.data as { reason: string }).reason !== 'time elapsed') break;
      }
    } else B.call(l.tool, l.args, c());
    if (A.sim.hash() !== B.sim.hash()) {
      at = `call ${l.n} ${l.tool} at UT ${t0.toFixed(1)}`;
      break;
    }
  }
  n++;
  if (!at) same++;
  console.log(`${at ? 'DIFFERS' : 'same   '} ${f.flight.padEnd(24)} whole ${A.report().score} / in pieces ${B.report().score} ${at ?? ''}`);
}
console.log(`${same} of ${n} benchmark flights (${run}, ${who}) end in the same state when every wait is cut into ${piece} s pieces.`);
