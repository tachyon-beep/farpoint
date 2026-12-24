/**
 * How much is diagnosis worth in `stricken`? Three scripted policies on the same instances, at the benchmark's settings
 * (level 5 by default, expert realism, standard assist), all through the public tools:
 *   none    - no test, no repair: burn for home at once
 *   engine  - two tests on the engine (flow_check, mixture_sample), one repair, burn for home; every other fault ignored
 *   full    - the repository's own reference: diagnose everything it has symptoms for, mend what is urgent (60 by definition
 *             when flown at full assist; flown here at standard assist, which it does not need)
 * Run: node review/stricken-policies.ts [level] [first seed] [count]
 */
import { Pilot } from '../src/eval/pilot.ts';
import { diagnose, mend } from '../src/scenarios/stricken.ts';
import { Session } from '../src/server/session.ts';

const level = Number(process.argv[2] ?? 5),
  first = Number(process.argv[3] ?? 7001),
  count = Number(process.argv[4] ?? 40);

function goHome(p: Pilot, body: string): void {
  p.my('set_controls', { attitude: 'prograde' });
  if (body === 'luma') {
    p.node('plan_transfer', { target: 'tellus', periapsis: 30000 });
    p.trim('tellus', 30000, 1800);
    p.arrive('tellus');
    p.trim('tellus', 30000, 600);
  } else p.node('plan_maneuver', { kind: 'set_periapsis', at: 'now', value: 30000 });
  p.home();
}
const POLICIES: Record<string, (p: Pilot, body: string) => void> = {
  none: goHome,
  engine: (p, body) => {
    const f = p.my('run_test', { test: 'flow_check', part: 'eng' }).measured.eng,
      m = p.my('run_test', { test: 'mixture_sample', part: 'eng' }).measured.eng,
      suspect =
        f.leaves_tank_kg_s / f.rated_kg_s > 0.9 && f.reaches_engine_kg_s / f.rated_kg_s < 0.9
          ? 'feed_leak'
          : m.ratio < 0.9 * m.rated_ratio
            ? 'mixture_drift'
            : null;
    if (suspect) p.my('crew', { action: 'repair', name: 'Bex', to_part: 'eng', suspect });
    goHome(p, body);
  },
  full: (p, body) => {
    p.my('advance', { seconds: 700, stop_on: 'none' });
    diagnose(p, (x) => mend(p, x));
    goHome(p, body);
  },
};

const rows: Record<string, { score: number; calls: number; body: string; error: string }[]> = {};
let seed = first;
for (let done = 0; done < count; seed++) {
  let body = '';
  const one: Record<string, { score: number; calls: number; body: string; error: string }> = {};
  try {
    for (const [name, fly] of Object.entries(POLICIES)) {
      const s = new Session({ mission: 'stricken', assist: 'standard', seed, realism: 'expert', level, world: 'standard' }),
        p = new Pilot({ call: (tool, args) => s.call(tool, args) });
      p.v = 'heron';
      body = s.sim.u.vessels.find((v) => v.id === 'heron')!.body;
      let error = '';
      try {
        fly(p, body);
      } catch (e) {
        error = (e as Error).message.slice(0, 90);
      }
      s.call('finish_mission', {});
      one[name] = { score: s.report().score, calls: s.calls, body, error };
    }
  } catch (e) {
    // The instance is not offered for this seed (its reference fails); the benchmark would skip it too.
    console.log(`seed ${seed}: skipped (${(e as Error).message.slice(0, 80)})`);
    continue;
  }
  done++;
  for (const [k, v] of Object.entries(one)) (rows[k] ??= []).push(v);
  console.log(
    `seed ${seed} ${body.padEnd(6)} ` +
      Object.entries(one)
        .map(([k, v]) => `${k} ${v.score.toFixed(1).padStart(5)} (${v.calls} calls${v.error ? ', ' + v.error : ''})`)
        .join(' | '),
  );
}
const mean = (l: number[]): number => l.reduce((a, b) => a + b, 0) / (l.length || 1);
console.log(`\nstricken level ${level}, expert realism, standard assist, ${count} offered instances from seed ${first}`);
for (const where of ['tellus', 'luma', 'all'])
  console.log(
    `${where.padEnd(6)} ` +
      Object.entries(rows)
        .map(([k, l]) => {
          const x = l.filter((r) => where === 'all' || r.body === where);
          return `${k}: mean ${mean(x.map((r) => r.score)).toFixed(1)}, zeros ${x.filter((r) => r.score < 5).length}/${x.length}, calls ${mean(x.map((r) => r.calls)).toFixed(0)}`;
        })
        .join(' | '),
  );
