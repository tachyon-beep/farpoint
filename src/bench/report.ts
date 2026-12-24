import { join } from 'node:path';
import { CAUSES } from './causes.ts';
import type { EpisodeResult } from './episode.ts';
import { Ledger } from './ledger.ts';
import type { Participant } from './participant.ts';
import { counted, type Manifest, readManifest, type Slot, slots } from './run.ts';
import { deviation, type Estimate, estimate, type Groups, mean, planned } from './stats.ts';
import { type Instance, scenarioOf } from './suite.ts';

/** A participant in one arrangement; the thing that has a score. */
export interface Entrant {
  label: string;
  participant: string;
  arrangement: Instance['arrangement'];
  /** Mean score of each instance over its repeats. */ scores: Map<string, number>;
  overall: Estimate | null;
  families: Record<string, Estimate>;
  levels: Record<string, Estimate>;
  planned: number;
  finished: number;
  unfinished: number;
  excluded: number;
  invalid: number;
  interrupted: number;
  missing: number;
  crewLost: number;
  causes: Record<string, number>;
  tokens: number | null;
  episodes: { slot: Slot; result: EpisodeResult }[];
}
export interface Comparison {
  a: string;
  b: string;
  estimate: Estimate;
  /** Null when nothing can be said about the spread. */ conclusive: boolean | null;
  families: Record<string, Estimate>;
  deviation: ReturnType<typeof deviation>;
  /** Detectable difference of 8 instances per family at the upper limit of the deviation. */ next: number | null;
}
export interface Analysis {
  manifest: Manifest;
  exploratory: boolean;
  instances: { development: number; 'held-out': number };
  entrants: Entrant[];
  comparisons: Comparison[];
  spent: { participant: string; dollars: number }[];
  warnings: string[];
}

const group = <T>(l: T[], key: (x: T) => string): Record<string, T[]> => Object.groupBy(l, key) as Record<string, T[]>;
const each = (g: Record<string, number[]>, f = (l: number[]): Groups => ({ all: l })): Record<string, Estimate> =>
  Object.fromEntries(Object.entries(g).map(([k, l]) => [k, estimate(f(l))!]));

export function analyse(out: string): Analysis {
  const manifest = readManifest(out),
    { suite, participants } = manifest,
    all = slots(out, manifest),
    ledger = new Ledger(join(out, 'spending.jsonl')),
    place = new Map(suite.instances.map((i) => [scenarioOf(i), i])),
    warnings: string[] = [];
  const good = (s: Slot): EpisodeResult | null => {
      const r = counted(s);
      return r && !r.excluded ? r : null;
    },
    hashes = new Map<string, Set<string>>(),
    versions = new Set<string>();
  for (const s of all) {
    const r = good(s);
    if (!r) continue;
    versions.add(r.simulator);
    const k = scenarioOf(s.instance);
    hashes.set(k, (hashes.get(k) ?? new Set()).add(r.startHash));
  }
  const unequal = [...hashes].filter(([, h]) => h.size > 1).map(([k]) => k);
  if (unequal.length) warnings.push(`Episodes of these instances began in different states and are not compared: ${unequal.join(', ')}.`);
  if (versions.size > 1) warnings.push(`The simulator was changed during the run (${versions.size} versions).`);

  const entrants = Object.values(group(all, (s) => `${s.participant.id}\n${s.instance.arrangement}`)).map((l): Entrant => {
    const { participant, instance } = l[0],
      results = l.map(counted),
      episodes = l.flatMap((slot) => {
        const result = good(slot);
        return result ? [{ slot, result }] : [];
      }),
      scores = new Map(
        Object.entries(group(episodes, (e) => scenarioOf(e.slot.instance))).map(([k, e]) => [k, mean(e.map((x) => x.result.score))]),
      ),
      points = [...scores].map(([k, score]) => ({ score, i: place.get(k)! })),
      by = (key: (i: Instance) => string, from = points): Groups =>
        Object.fromEntries(Object.entries(group(from, (p) => key(p.i))).map(([k, p]) => [k, p.map((x) => x.score)])),
      attempts = l.flatMap((s) => s.attempts),
      causes: Record<string, number> = {};
    for (const { result } of episodes) if (result.cause) causes[result.cause.id] = (causes[result.cause.id] ?? 0) + 1;
    return {
      label: participant.id + (instance.arrangement === 'solo' ? '' : ` (${instance.arrangement})`),
      participant: participant.id,
      arrangement: instance.arrangement,
      scores,
      overall: estimate(by((i) => i.mission)),
      families: each(by((i) => i.mission)),
      levels: Object.fromEntries(
        Object.entries(group(points, (p) => (p.i.level ? `level ${p.i.level}` : 'fixed missions'))).map(([k, p]) => [
          k,
          estimate(by((i) => i.mission, p))!,
        ]),
      ),
      planned: l.length,
      finished: results.filter((r) => r?.status === 'finished').length,
      unfinished: results.filter((r) => r?.status === 'unfinished').length,
      excluded: results.filter((r) => r?.excluded).length,
      invalid: attempts.filter((r) => r?.status === 'invalid').length,
      interrupted: attempts.filter((r) => !r || r.status === 'stopped').length,
      missing: results.filter((r) => !r).length,
      crewLost: episodes.reduce((n, e) => n + e.result.report.crewLost.length, 0),
      causes,
      tokens: episodes.every((e) => e.result.usage)
        ? episodes.reduce((n, e) => n + Object.values(e.result.usage!).reduce((x, y) => x + y, 0), 0)
        : null,
      episodes,
    };
  });

  const comparisons: Comparison[] = [];
  entrants.forEach((a, n) => {
    for (const b of entrants.slice(n + 1)) {
      if (a.participant !== b.participant && a.arrangement !== b.arrangement) continue;
      const pairs = [...a.scores].flatMap(([k, x]) => {
          const y = b.scores.get(k);
          return y === undefined || unequal.includes(k) ? [] : [{ d: x - y, family: place.get(k)!.mission }];
        }),
        g = Object.fromEntries(Object.entries(group(pairs, (p) => p.family)).map(([k, l]) => [k, l.map((p) => p.d)])),
        e = estimate(g);
      if (!e) continue;
      const dev = deviation(g);
      comparisons.push({
        a: a.label,
        b: b.label,
        estimate: e,
        conclusive: e.low === null ? null : e.low > 0 || e.high! < 0,
        families: each(g),
        deviation: dev,
        next: dev && planned(dev.upper80, e.families, 8),
      });
    }
  });
  const count = (p: Instance['purpose']): number => new Set(suite.instances.filter((i) => i.purpose === p).map((i) => i.seed)).size;
  return {
    manifest,
    exploratory: count('development') > 0,
    instances: { development: count('development'), 'held-out': count('held-out') },
    entrants,
    comparisons,
    spent: participants.map((p) => ({ participant: p.id, dollars: ledger.of(join('episodes', p.id) + '/') })),
    warnings,
  };
}

// ---- Wording shared by both forms ----

const n1 = (x: number): string => x.toFixed(1);
const range = (e: Estimate): string => (e.low === null ? 'no interval' : `${n1(e.low)} to ${n1(e.high!)}`);
const signed = (x: number): string => (x > 0 ? '+' : '') + n1(x);
export function verdict(c: Comparison): string {
  const e = c.estimate;
  if (c.conclusive === null) return 'INCONCLUSIVE: too few instances to judge the spread.';
  const d = `A true difference of ${n1(e.detectable!)} points would have been found with 80% probability.`;
  return c.conclusive ? `${e.mean > 0 ? c.a : c.b} scored higher. ${d}` : `INCONCLUSIVE: the interval contains zero. ${d}`;
}
const basis = (a: Analysis): string =>
  a.exploratory
    ? `EXPLORATORY: ${a.instances.development} development instance(s)${a.instances['held-out'] ? ` and ${a.instances['held-out']} held-out` : ''}. Settings may have been chosen on these seeds, so the results support no claim.`
    : `${a.instances['held-out']} held-out instances.`;
const NOTES = [
  'A score of 60 in a generated scenario equals a plain scripted solution flown with full assistance, whatever assistance the participant had. 100 is the stated bound. Each own crew member lost costs 20.',
  'The unit is one scenario instance; repeats are averaged first. Families count equally. Intervals are 95% t intervals stratified by family with Satterthwaite degrees of freedom.',
  'Intervals for the means of single participants can be slightly too narrow when most episodes score alike and a few fail.',
  'An interval can reach beyond the possible scores when instances are few.',
  'Results speak about these families and settings, not about all missions.',
];
const primary = (a: Analysis): string =>
  a.comparisons.length === 1
    ? 'Primary endpoint: mean paired difference in score. Everything else is secondary.'
    : `${a.comparisons.length} comparisons, each with its own 95% interval and no correction for their number.`;
const settings = (p: Participant): string => {
  const { id, ...rest } = p;
  void id;
  return JSON.stringify(rest);
};
const lost = (e: Entrant): string =>
  Object.keys(CAUSES)
    .filter((k) => e.causes[k])
    .map((k) => `${CAUSES[k]} ${e.causes[k]}`)
    .join(', ') || 'none';
const COUNTS = ['planned', 'finished', 'unfinished', 'missing', 'invalid', 'excluded', 'interrupted'] as const;

export function textReport(a: Analysis): string {
  const { suite, participants } = a.manifest,
    out: string[] = [`Suite ${suite.name}: ${suite.about}`, basis(a), ...a.warnings.map((w) => `WARNING: ${w}`), ''],
    table = (rows: string[][]): void => {
      const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
      for (const r of rows) out.push('  ' + r.map((c, i) => (i ? c.padStart(w[i]) : c.padEnd(w[i]))).join('  '));
      out.push('');
    };
  out.push('SCORES (mean, 95% interval, instances)');
  for (const e of a.entrants) {
    if (!e.overall) {
      out.push(`  ${e.label}: no scored episodes`, '');
      continue;
    }
    table([
      [e.label, n1(e.overall.mean), range(e.overall), String(e.overall.n)],
      ...Object.entries({ ...e.families, ...e.levels }).map(([k, x]) => [`  ${k}`, n1(x.mean), range(x), String(x.n)]),
    ]);
  }
  if (a.comparisons.length) {
    out.push('PAIRED COMPARISONS', `  ${primary(a)}`);
    for (const c of a.comparisons) {
      out.push(`  ${c.a} minus ${c.b}: ${signed(c.estimate.mean)} (${range(c.estimate)}), ${c.estimate.n} pairs`, `    ${verdict(c)}`);
      for (const [k, x] of Object.entries(c.families)) out.push(`    ${k}: ${signed(x.mean)} (${range(x)}), ${x.n} pairs`);
      if (c.deviation)
        out.push(
          `    Deviation of paired differences ${n1(c.deviation.sd)}, upper 80% limit ${n1(c.deviation.upper80)}; at that limit 8 instances in each family would detect ${n1(c.next!)} points.`,
        );
    }
    out.push('');
  }
  out.push('EPISODES');
  table([['', ...COUNTS], ...a.entrants.map((e) => [e.label, ...COUNTS.map((k) => String(e[k]))])]);
  out.push('CAUSES OF THE MAIN LOSS OF POINTS');
  for (const e of a.entrants) out.push(`  ${e.label}: ${lost(e)}. Crew lost: ${e.crewLost}.`);
  const odd = a.entrants.flatMap((e) => e.episodes.filter((x) => x.result.cause?.id === 'unmatched'));
  if (odd.length) out.push('  Unmatched:', ...odd.map((x) => `    ${x.slot.name}: score ${x.result.score}, ${x.result.end}`));
  out.push('', 'COST AND SETTINGS');
  for (const p of participants) {
    out.push(
      `  ${p.id}: ${a.spent.find((x) => x.participant === p.id)!.dollars.toFixed(2)} dollars${p.kind === 'api' ? '' : ' as declared or told by the agent'}`,
      `    ${settings(p)}`,
    );
    for (const e of a.entrants)
      if (e.participant === p.id)
        out.push(`    ${e.label}: ${e.tokens === null ? 'token use not reported' : `${e.tokens} tokens in scored episodes`}`);
  }
  out.push(`  Limits per episode: ${JSON.stringify(suite.limits)}`, '', 'NOTES', ...NOTES.map((n) => `  - ${n}`));
  return out.join('\n') + '\n';
}

const esc = (s: unknown): string => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const row = (cells: unknown[], tag = 'td'): string => `<tr>${cells.map((c) => `<${tag}>${esc(c)}</${tag}>`).join('')}</tr>`;
const tableOf = (head: string[], rows: unknown[][]): string =>
  `<div class="scroll"><table><thead>${row(head, 'th')}</thead><tbody>${rows.map((r) => row(r)).join('')}</tbody></table></div>`;
/** Dots for single values, a bar for the interval and a mark for the mean. */
function chart(rows: { label: string; e: Estimate; dots: number[] }[], lo: number, hi: number, ticks: number[]): string {
  const X = (v: number): number => 190 + (500 * (Math.min(hi, Math.max(lo, v)) - lo)) / (hi - lo),
    H = rows.length * 34 + 30;
  return `<svg viewBox="0 0 720 ${H}" role="img" aria-label="Means with 95% intervals">${ticks
    .map(
      (t) =>
        `<path class="${t === 0 && lo < 0 ? 'zero' : 'grid'}" d="M${X(t)} 6V${H - 22}"/><text x="${X(t)}" y="${H - 6}" text-anchor="middle">${t}</text>`,
    )
    .join('')}${rows
    .map(({ label, e, dots }, i) => {
      const y = 22 + i * 34;
      return `<text x="180" y="${y + 4}" text-anchor="end">${esc(label.length > 26 ? label.slice(0, 25) + '…' : label)}</text>${dots
        .map((d) => `<circle class="dot" cx="${X(d)}" cy="${y}" r="3"/>`)
        .join(
          '',
        )}${e.low === null ? '' : `<path class="bar" d="M${X(e.low)} ${y}H${X(e.high!)}"/>`}<path class="mean" d="M${X(e.mean)} ${y - 8}v16"/>`;
    })
    .join('')}</svg>`;
}
const STYLE = `:root{color-scheme:light dark;--ink:#1c2430;--soft:#5b6675;--line:#d5dae1;--mark:#1f5fbf;--warn:#9a4b00;--page:#fff}
@media(prefers-color-scheme:dark){:root{--ink:#e6eaf0;--soft:#9aa6b5;--line:#333c48;--mark:#7fb0ff;--warn:#ffb46b;--page:#12161c}}
body{font:15px/1.5 system-ui,sans-serif;color:var(--ink);background:var(--page);max-width:60rem;margin:2rem auto;padding:0 1rem}
h1{font-size:1.5rem;margin:0}h2{font-size:1.1rem;margin:2.2rem 0 .5rem}.warn{color:var(--warn);font-weight:600}.soft{color:var(--soft)}
.scroll{overflow-x:auto}table{border-collapse:collapse;font-variant-numeric:tabular-nums;margin:.5rem 0}
th,td{text-align:left;padding:.25rem .8rem .25rem 0;border-bottom:1px solid var(--line);vertical-align:top}th{color:var(--soft);font-weight:600}
svg{width:100%;height:auto}svg text{fill:var(--soft);font-size:12px}.grid{stroke:var(--line)}.zero{stroke:var(--soft)}
.dot{fill:var(--mark);opacity:.3}.bar{stroke:var(--mark);stroke-width:3}.mean{stroke:var(--mark);stroke-width:4}code{word-break:break-all}`;

export function htmlReport(a: Analysis): string {
  const { suite, participants } = a.manifest,
    scored = a.entrants.filter((e) => e.overall),
    find = (label: string): Entrant => a.entrants.find((e) => e.label === label)!;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Farpoint: ${esc(suite.name)}</title><style>${STYLE}</style>
<h1>Farpoint suite ${esc(suite.name)}</h1><p>${esc(suite.about)}</p><p${a.exploratory ? ' class="warn"' : ''}>${esc(basis(a))}</p>
${a.warnings.map((w) => `<p class="warn">${esc(w)}</p>`).join('')}
<h2>Scores</h2>${chart(
    scored.map((e) => ({ label: e.label, e: e.overall!, dots: [...e.scores.values()] })),
    0,
    100,
    [0, 20, 40, 60, 80, 100],
  )}
${tableOf(
  ['Participant', 'Group', 'Mean', '95% interval', 'Instances'],
  scored.flatMap((e) =>
    Object.entries({ all: e.overall!, ...e.families, ...e.levels }).map(([k, x]) => [e.label, k, n1(x.mean), range(x), x.n]),
  ),
)}
${
  a.comparisons.length
    ? `<h2>Paired comparisons</h2><p class="soft">${esc(primary(a))}</p>${chart(
        a.comparisons.map((c) => ({
          label: `${c.a} − ${c.b}`,
          e: c.estimate,
          dots: [...find(c.a).scores].flatMap(([k, x]) => {
            const y = find(c.b).scores.get(k);
            return y === undefined ? [] : [x - y];
          }),
        })),
        -100,
        100,
        [-100, -50, 0, 50, 100],
      )}${a.comparisons
        .map(
          (c) =>
            `<h3>${esc(c.a)} minus ${esc(c.b)}</h3><p${c.conclusive ? '' : ' class="warn"'}>${esc(`${signed(c.estimate.mean)} (${range(c.estimate)}). ${verdict(c)}`)}</p>${tableOf(
              ['Family', 'Difference', '95% interval', 'Pairs'],
              Object.entries(c.families).map(([k, x]) => [k, signed(x.mean), range(x), x.n]),
            )}${c.deviation ? `<p class="soft">Deviation of paired differences ${n1(c.deviation.sd)}, upper 80% limit ${n1(c.deviation.upper80)}; at that limit 8 instances in each family would detect ${n1(c.next!)} points.</p>` : ''}`,
        )
        .join('')}`
    : ''
}
<h2>Episodes</h2>${tableOf(
    ['Participant', ...COUNTS],
    a.entrants.map((e) => [e.label, ...COUNTS.map((k) => e[k])]),
  )}
<h2>Causes of the main loss of points</h2>${tableOf(
    ['Participant', 'Causes', 'Crew lost'],
    a.entrants.map((e) => [e.label, lost(e), e.crewLost]),
  )}
<details><summary>Every scored episode</summary>${tableOf(
    ['Participant', 'Instance', 'Repeat', 'Score', 'Ended', 'Cause', 'At UT', 'Evidence'],
    a.entrants.flatMap((e) =>
      e.episodes.map(({ slot, result: r }) => [
        e.label,
        scenarioOf(slot.instance),
        slot.repeat,
        r.score,
        r.end,
        r.cause ? CAUSES[r.cause.id] : '',
        r.cause ? r.cause.ut.toFixed(0) : '',
        r.cause?.evidence ?? '',
      ]),
    ),
  )}</details>
<h2>Cost and settings</h2>${tableOf(
    ['Participant', 'Dollars', 'Settings'],
    participants.map((p) => [p.id, a.spent.find((x) => x.participant === p.id)!.dollars.toFixed(2), settings(p)]),
  )}<p>Limits per episode: <code>${esc(JSON.stringify(suite.limits))}</code></p>
<h2>Notes</h2><ul>${NOTES.map((n) => `<li>${esc(n)}</li>`).join('')}</ul></html>
`;
}
