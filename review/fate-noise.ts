/**
 * How much do the random part failures alone move a score? The repository's own reference solution (the flight that defines
 * 60 points) is flown again on offered instances, at full assist as it was written, but with the hazards a participant
 * meets switched on (the reference is proven with failures off, src/server/session.ts:161). A perfect repeat scores 60.
 * Run: node review/fate-noise.ts [family=tanker] [level=4] [first seed=7001] [count=60]
 */
import { hash01 } from '../src/core/rng.ts';
import { Pilot } from '../src/eval/pilot.ts';
import { FAMILIES } from '../src/scenarios/engine.ts';
import { Session } from '../src/server/session.ts';

const family = process.argv[2] ?? 'tanker',
  level = Number(process.argv[3] ?? 4),
  first = Number(process.argv[4] ?? 7001),
  count = Number(process.argv[5] ?? 60),
  realism = family === 'stricken' ? 'expert' : 'realistic',
  scores: number[] = [];
let seed = first,
  failures = 0;
for (; scores.length < count; seed++) {
  let s: Session;
  try {
    s = new Session({ mission: family, assist: 'full', seed, realism, level, world: 'standard' });
  } catch {
    continue; // not offered: the reference fails even without hazards
  }
  const rnd = (key: string): number => hash01(seed, `scenario/${family}/${key}`),
    c = { family, level, seed, world: 'standard' as const, realism, rnd, pick: (k: string, a: number, b: number) => a + Math.floor(rnd(k) * (b - a + 1)) };
  let error = '';
  try {
    FAMILIES[family].witness(new Pilot({ call: (tool, args) => s.call(tool, args) }), c as never);
  } catch (e) {
    error = (e as Error).message.slice(0, 110);
  }
  const events = s.sim.u.events.filter((e) => e.type === 'anomaly').map((e) => e.msg.slice(0, 70));
  s.call('finish_mission', {});
  const score = s.report().score;
  scores.push(score);
  if (events.length) failures++;
  if (score < 55 || events.length) console.log(`seed ${seed}: ${score.toFixed(1)} ${events.join(' ; ')} ${error ? '| ' + error : ''}`);
}
const m = scores.reduce((a, b) => a + b, 0) / scores.length,
  sd = Math.sqrt(scores.reduce((a, b) => a + (b - m) ** 2, 0) / (scores.length - 1));
console.log(
  `\n${family} level ${level}: reference flown with hazards on, ${count} offered instances from seed ${first}: mean ${m.toFixed(1)} (60 without hazards), SD ${sd.toFixed(1)}, below 30: ${scores.filter((x) => x < 30).length}, flights with any anomaly: ${failures}`,
);
