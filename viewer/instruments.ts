import type { TelemetryView } from '../src/server/contract.ts';
import { getTelemetry } from './api.ts';
import { fmtNum, fmtSpan } from './format.ts';
import { $, el } from './hud.ts';
import type { Store } from './store.ts';

/** `factor` converts to the unit shown; `least` is the smallest range drawn, so that noise does not look like a change. */
interface Chart {
  key: string;
  label: string;
  unit: string;
  digits: number;
  least: number;
  factor?: number;
  /** Switched rather than drifting: held between records, which can be far apart in a coast. */ step?: true;
}
const CHARTS: Chart[] = [
  { key: 'thrust', label: 'Thrust', unit: ' kN', digits: 1, least: 1, factor: 1e-3, step: true },
  { key: 'acceleration', label: 'Felt load', unit: ' m/s²', digits: 2, least: 0.5, step: true },
  { key: 'chamber', label: 'Chamber', unit: '%', digits: 0, least: 5, step: true },
  { key: 'flow', label: 'Engine flow', unit: ' kg/s', digits: 1, least: 0.5, step: true },
  { key: 'tank', label: 'Tanks', unit: ' kg', digits: 0, least: 5 },
  { key: 'mono', label: 'Monoprop', unit: ' kg', digits: 1, least: 1 },
  { key: 'charge', label: 'Charge', unit: '%', digits: 0, least: 5 },
  { key: 'solar_input', label: 'Generation', unit: ' ec/s', digits: 2, least: 0.2, step: true },
  { key: 'load', label: 'Load', unit: ' ec/s', digits: 2, least: 0.2, step: true },
  { key: 'signal', label: 'Signal', unit: ' dB', digits: 1, least: 2 },
  { key: 'pitch', label: 'Pitch', unit: '°', digits: 1, least: 1 },
  { key: 'heading', label: 'Heading', unit: '°', digits: 1, least: 1 },
  { key: 'turn_rate', label: 'Turn rate', unit: '°/s', digits: 2, least: 0.2 },
  { key: 'sun_angle', label: 'Sun angle', unit: '°', digits: 1, least: 1 },
];
const COLORS = ['#4fc3f7', '#e8a55c', '#7fd88f', '#d6a5c9', '#d9d36a', '#8f9df0'];
const SVG = 'http://www.w3.org/2000/svg',
  HEIGHT = 30,
  INTERVAL = 1000;

interface Cell {
  chart: Chart;
  /** Positions in a row, with the part they belong to. */ columns: { at: number; part: string }[];
  value: HTMLElement;
  cursor: HTMLElement;
}

/** Recorded instrument channels of the selected vessel as small charts. */
export class Instruments {
  private data: TelemetryView | null = null;
  private asked = '';
  private askedAt = 0;
  private drawn = '';
  private cells: Cell[] = [];
  private from = 0;
  private to = 0;
  private shownAt = NaN;

  constructor() {
    $('span').onchange = () => {
      this.drawn = '';
    };
  }

  /** Fetches the channels again when time has passed or another vessel is selected. */
  async poll(store: Store, id: string | null): Promise<void> {
    if (store.get(id)?.kind !== 'craft') {
      this.data = null;
      this.asked = '';
      return;
    }
    const { session, ut } = store.state!,
      key = `${session}|${id}|${ut}|${store.get(id)!.rev}`,
      now = performance.now();
    if (key === this.asked || (this.data?.vessel === id && now - this.askedAt < INTERVAL)) return;
    this.askedAt = now;
    try {
      this.data = await getTelemetry(id!);
      this.asked = key;
      this.drawn = '';
    } catch {
      // The state poll reports lost connections and refusals.
      this.data = null;
    }
  }

  /** Shows the readings as of playback time t; `live` hides the time cursor. */
  draw(id: string | null, t: number, live: boolean): void {
    const d = this.data?.vessel === id ? this.data : null;
    $('instruments-box').hidden = !d;
    if (!d) return;
    if (!this.drawn) {
      this.drawn = d.vessel;
      this.rebuild(d);
    }
    const at = live ? this.to : t;
    if (at === this.shownAt) return;
    this.shownAt = at;
    const row = d.rows.findLast((r) => r[0]! <= at + 1e-6),
      x = this.to > this.from ? ((at - this.from) / (this.to - this.from)) * 100 : 100;
    for (const c of this.cells) {
      const f = c.chart.factor ?? 1,
        read = c.columns.map(({ at, part }) => ({ part, x: row?.[at] ?? null })),
        known = read.flatMap((r) => (r.x === null ? [] : [r.x * f])),
        lo = fmtNum(Math.min(...known), c.chart.digits),
        hi = fmtNum(Math.max(...known), c.chart.digits);
      c.value.textContent = !known.length ? '–' : (lo === hi ? lo : `${lo} to ${hi}`) + c.chart.unit;
      c.value.title = read.map((r) => `${r.part}: ${fmtNum(r.x === null ? null : r.x * f, c.chart.digits, c.chart.unit)}`).join('\n');
      c.cursor.hidden = live || x < 0 || x > 100;
      c.cursor.style.left = `${x}%`;
    }
  }

  private rebuild(d: TelemetryView): void {
    const span = Number($<HTMLSelectElement>('span').value) || Infinity,
      rows = d.rows;
    this.cells = [];
    this.shownAt = NaN;
    this.to = rows.at(-1)?.[0] ?? 0;
    this.from = Math.max(rows[0]?.[0] ?? 0, this.to - span);
    // One record from before the window lets the lines enter at its edge.
    const used = rows.slice(Math.max(0, rows.findIndex((r) => r[0]! >= this.from) - 1)),
      covered = this.to - this.from;
    $('instruments-note').textContent = !rows.length
      ? 'Out of contact: no readings arrive.'
      : [
          covered > 0 ? `The last ${fmtSpan(covered)}` : 'Lines appear as time passes',
          d.contact ? '' : 'out of contact, so the team cannot read this now',
        ]
          .filter(Boolean)
          .join('; ') + '.';
    $('charts').replaceChildren(
      ...CHARTS.flatMap((chart) => {
        const columns = d.channels.flatMap((k, i) => {
          const [name, part] = k.split(/:(.*)/s);
          return name === chart.key ? [{ at: i + 1, part: part ?? chart.label }] : [];
        });
        return columns.length ? [this.cell(chart, columns, used)] : [];
      }),
    );
  }
  private cell(chart: Chart, columns: Cell['columns'], rows: TelemetryView['rows']): HTMLElement {
    const f = chart.factor ?? 1,
      all = rows.flatMap((r) => columns.flatMap((c) => (r[c.at] === null ? [] : [r[c.at]! * f])));
    let lo = Infinity,
      hi = -Infinity;
    for (const x of all) {
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
    const grow = Math.max(0, chart.least - (hi - lo)) / 2;
    // Quantities that never go below zero are not drawn as if they could.
    const bottom = lo >= 0 ? Math.max(0, lo - grow) : lo - grow,
      top = hi + grow,
      svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', `0 0 100 ${HEIGHT}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    if (this.to > this.from)
      columns.forEach((c, i) => {
        let path = '',
          last: number | null = null;
        for (const r of rows) {
          const x = r[c.at];
          if (x !== null) {
            // A heading passing north jumps from 360 to 0.
            const joined = last !== null && !(chart.key === 'heading' && Math.abs(x - last) > 180);
            const at = (((r[0]! - this.from) / (this.to - this.from)) * 100).toFixed(2);
            path += `${!joined ? 'M' : chart.step ? `H${at}L` : 'L'}${at} ${(1 + (1 - (x * f - bottom) / (top - bottom)) * (HEIGHT - 2)).toFixed(2)}`;
          }
          last = x;
        }
        const p = document.createElementNS(SVG, 'path');
        p.setAttribute('d', path);
        p.setAttribute('stroke', COLORS[i % COLORS.length]);
        svg.append(p);
      });
    const value = el('b', null),
      cursor = el('i', { className: 'cursor', hidden: true });
    this.cells.push({ chart, columns, value, cursor });
    return el(
      'div',
      null,
      el('div', { className: 'cap' }, el('span', null, chart.label), value),
      el(
        'div',
        { className: 'plot' },
        svg,
        ...(all.length && this.to > this.from
          ? [el('small', { className: 'hi' }, fmtNum(top, chart.digits)), el('small', { className: 'lo' }, fmtNum(bottom, chart.digits))]
          : []),
        cursor,
      ),
    );
  }
}
