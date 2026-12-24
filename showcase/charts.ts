/** Draws the charts in docs/media from the published scores. Run with: npm run charts */
import { readFileSync, writeFileSync } from 'node:fs';
import { type Estimate, estimate, type Groups, mean } from '../src/bench/stats.ts';

export interface Row {
  run: string;
  participant: string;
  family: string;
  level: string;
  seed: string;
  arrangement: string;
  score: number;
  dollars: number;
}
export function scores(): Row[] {
  const [head, ...lines] = readFileSync(new URL('../bench/data/2026-12.csv', import.meta.url), 'utf8')
      .trim()
      .split('\n'),
    names = head.split(',');
  return lines.map((l) => {
    const o = Object.fromEntries(l.split(',').map((x, i) => [names[i], x]));
    return { ...o, score: +o.score, dollars: +o.dollars } as unknown as Row;
  });
}
/** Paired difference a minus b, by family. */
export function compare(rows: Row[], run: string, a: string, b: string): Estimate {
  const at = (p: string): Map<string, Row> =>
      new Map(rows.filter((r) => r.run === run && r.participant === p && r.arrangement === 'solo').map((r) => [r.family + r.seed, r])),
    other = at(b),
    g: Groups = {};
  for (const [k, r] of at(a)) (g[r.family] ??= []).push(r.score - other.get(k)!.score);
  return estimate(g)!;
}

const STYLE = `<style>
  text { font: 14px system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #1f2933 } .soft { fill: #5b6875 } .b { font-weight: 650 } .t { font-size: 17px; font-weight: 650 }
  .grid { stroke: #d5dce3 } .a { fill: #1f7ae0 } .z { fill: #d9791e } .c { fill: #7a4fd0 } .link { stroke: #aab5c0; stroke-width: 3 } .bar { stroke: #1f2933; stroke-width: 2 }
  @media (prefers-color-scheme: dark) { text { fill: #dbe4ec } .soft { fill: #93a4b3 } .grid { stroke: #2b3845 } .a { fill: #4fa8ff } .z { fill: #ffa94d } .c { fill: #b08cff } .link { stroke: #51606f } .bar { stroke: #dbe4ec } }
</style>`,
  svg = (w: number, h: number, title: string, body: string): string =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${title}">${STYLE}\n<text x="0" y="20" class="t">${title}</text>\n${body}\n</svg>\n`,
  text = (x: number, y: number, s: string, c = '', anchor = 'start'): string =>
    `<text x="${x}" y="${y}" class="${c}" text-anchor="${anchor}">${s}</text>`;
const LABEL: Record<string, string> = {
  tanker: 'Fill a fuel depot',
  castaways: 'Rescue nine people',
  prospector: 'Hunt for science',
  shield: 'Deflect an asteroid',
  stricken: 'Save a crippled ship',
  convoy: 'Land six freighters',
};

function heldOut(rows: Row[]): string {
  const x = (v: number): number => 190 + v * 5.6,
    of = (p: string, f?: string): number =>
      mean(rows.filter((r) => r.run === 'final' && r.participant === p && (!f || r.family === f)).map((r) => r.score)),
    line = (y: number, name: string, a: number, b: number, bold: boolean): string =>
      text(0, y + 5, name, bold ? 'b' : '') +
      `<line class="link" x1="${x(b)}" x2="${x(a)}" y1="${y}" y2="${y}"/><circle class="z" cx="${x(b)}" cy="${y}" r="${bold ? 8 : 6}"/><circle class="a" cx="${x(a)}" cy="${y}" r="${bold ? 8 : 6}"/>` +
      text(x(b) - 13, y + 5, b.toFixed(0), bold ? 'b' : 'soft', 'end') +
      text(x(a) + 13, y + 5, a.toFixed(0), bold ? 'b' : '');
  const grid = [0, 20, 40, 60, 80, 100]
      .map(
        (v) =>
          `<line class="grid" x1="${x(v)}" x2="${x(v)}" y1="58" y2="336"${v === 60 ? ' stroke-dasharray="4 4"' : ''}/>` +
          text(x(v), 356, String(v), 'soft', 'middle'),
      )
      .join(''),
    body = Object.keys(LABEL)
      .map((f, i) => line(122 + i * 38, LABEL[f], of('gpt-6.2-sol', f), of('gpt-6-luna', f), false))
      .join('\n');
  return svg(
    800,
    392,
    'Same 48 scenarios, two models',
    `<circle class="a" cx="196" cy="41" r="6"/>${text(208, 46, 'gpt-6.2-sol')}<circle class="z" cx="326" cy="41" r="6"/>${text(338, 46, 'gpt-6-luna')}\n${grid}\n${line(80, 'All 48', of('gpt-6.2-sol'), of('gpt-6-luna'), true)}\n${body}\n${text(190, 382, 'Mean score. 60 is a plain scripted flight, 100 the stated bound.', 'soft')}`,
  );
}
function costs(rows: Row[]): string {
  const x = (d: number): number => 90 + ((Math.log10(d) + 1.4) / 2) * 640,
    y = (s: number): number => 300 - s * 2.4,
    dot = (p: string, c: string, left = false): string => {
      const l = rows.filter((r) => r.run === 'screen' && r.participant === p),
        d = mean(l.map((r) => r.dollars)),
        s = mean(l.map((r) => r.score));
      return `<circle class="${c}" cx="${x(d)}" cy="${y(s)}" r="9"/>${text(x(d) + (left ? -16 : 16), y(s) - 4, p, 'b', left ? 'end' : 'start')}${text(x(d) + (left ? -16 : 16), y(s) + 14, `${s.toFixed(0)} points for $${d.toFixed(2)}`, 'soft', left ? 'end' : 'start')}`;
    };
  return svg(
    800,
    366,
    'What a mission costs, and what it buys',
    [0, 20, 40, 60, 80, 100]
      .map((s) => `<line class="grid" x1="90" x2="730" y1="${y(s)}" y2="${y(s)}"/>${text(80, y(s) + 5, String(s), 'soft', 'end')}`)
      .join('') +
      [0.05, 0.1, 0.25, 0.5, 1, 2].map((d) => text(x(d), 322, `$${d}`, 'soft', 'middle')).join('') +
      dot('gpt-6-luna', 'z') +
      dot('gpt-6.2-sol', 'a') +
      dot('gpt-6.3-astra', 'c', true) +
      text(90, 352, 'Mean score against cost per mission, on the 24 screening scenarios (exploratory).', 'soft'),
  );
}

if (import.meta.main) {
  const rows = scores(),
    out = (f: string, s: string): void => writeFileSync(new URL(`../docs/media/${f}`, import.meta.url), s),
    e = compare(rows, 'final', 'gpt-6.2-sol', 'gpt-6-luna');
  out('held-out.svg', heldOut(rows));
  out('cost.svg', costs(rows));
  console.log(`Held out: +${e.mean.toFixed(1)} (${e.low!.toFixed(1)} to ${e.high!.toFixed(1)}), ${e.n} pairs`);
}
