import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import type { Frame } from '../core/sim.ts';
import type { Recording, StateView, VesselView } from './contract.ts';
import { type ReplayResult, replay } from './replay.ts';
import type { LogLine, Session } from './session.ts';
import { stateView, systemView } from './views.ts';

const ROOT = fileURLToPath(new URL('../../viewer/', import.meta.url)),
  /** Frames closer together than this are left out unless something burns or changes, s. */ APART = 1,
  FEED = 420;

/** A call in the words of the agents' message feed. */
function told(l: LogLine): string {
  const a = { ...(l.args as Record<string, unknown>) };
  if (l.tool === 'post_message') return String(a.text);
  if (l.tool === 'finish_mission') return `Finished. ${a.summary ?? ''}`;
  // What was asked to be measured says little to a spectator.
  for (const k of ['fields', 'samples', 'stop_on']) delete a[k];
  const { vessel, program, design, ...rest } = a as {
      vessel?: string;
      program?: { phases?: { name?: string }[] };
      design?: { name?: string } | string;
    },
    parts = [
      vessel && `(${vessel})`,
      design && (typeof design === 'string' ? design : (design.name ?? 'own design')),
      program && `phases: ${(program.phases ?? []).map((p, i) => p.name ?? i + 1).join(', ')}`,
      Object.entries(rest)
        .map(([k, v]) => `${k} ${typeof v === 'object' ? JSON.stringify(v) : v}`)
        .join(', '),
    ].filter(Boolean),
    text = `${l.tool.replaceAll('_', ' ')} ${parts.join(' ')}`.trim();
  return (text.length > FEED ? text.slice(0, FEED) + ' ...' : text) + (l.ok ? '' : ` - refused: ${l.error ?? ''}`);
}

/** Flies a log again and keeps what the viewer needs to show it without a server. */
export function record(file: string, by: string, moments: Recording['moments'] = []): { recording: Recording; result: ReplayResult } {
  const steps: Recording['steps'] = [],
    vessels: VesselView[] = [],
    known = new Map<string, number>(),
    feed: StateView['messages'] = [],
    frames: Frame[] = [];
  let next = 0,
    /** When the call was made; the log notes when it ended. */ asked = 0;
  const take = (s: Session): void => {
    for (const f of s.sim.frames.slice(Math.max(0, next - s.sim.frameBase))) {
      const last = frames.at(-1),
        same =
          last && last.v.length === f.v.length && !f.v.some((v, i) => v.th || last.v[i].th || v.g !== last.v[i].g || v.b !== last.v[i].b);
      if (!same || f.ut - last.ut >= APART) frames.push(f);
    }
    next = s.sim.frameBase + s.sim.frames.length;
    const { vessels: now, messages: _, ...st } = stateView(s, { referee: !!s.sim.u.realism.hidden });
    steps.push({
      ...st,
      session: 1,
      frameEnd: frames.length,
      messages: feed.slice(-60),
      // The same vessel looks alike in most steps; each look is stored once.
      vessels: now.map((v) => {
        const key = JSON.stringify(v);
        if (!known.has(key)) {
          known.set(key, vessels.length);
          vessels.push(v);
        }
        return known.get(key)!;
      }),
    });
  };
  const result = replay(file, (s, l) => {
    if (l && 'note' in l) {
      feed.push({ ut: s.sim.u.ut, from: by, role: 'thinking aloud', text: String(l.note) });
      return;
    }
    if (l) feed.push({ ut: asked, from: l.from === 'director' ? by : l.from, role: l.role, text: told(l) });
    else {
      // Long steps are shown event by event.
      let events = 0;
      const track = s.sim.watch;
      s.sim.watch = (sim) => {
        track?.(sim);
        const n = s.sim.u.events.length;
        if (n !== events) take(s);
        events = n;
      };
    }
    asked = s.sim.u.ut;
    take(s);
  });
  return { recording: { by, moments, system: { ...systemView(result.session), session: 1 }, vessels, steps, frames }, result };
}

/** Digits beyond these cannot be seen and double the size. */
const short = (_: string, v: unknown): unknown => (typeof v === 'number' && !Number.isInteger(v) ? +v.toPrecision(9) : v);

/** One web page with the viewer and a recording inside; opens from disk. */
export function page(r: Recording): string {
  const read = (f: string): string => readFileSync(ROOT + f, 'utf8'),
    title = `${r.steps.at(-1)!.mission?.title ?? 'Flight'} flown by ${r.by}`.replace(/[<&]/g, ''),
    data = gzipSync(JSON.stringify(r, short), { level: 9 }).toString('base64'),
    // A closing tag inside a string would end the script early.
    code = read('dist/main.js').replaceAll('</script', '<\\/script');
  return read('index.html')
    .replace('<body>', '<body class="watching">')
    .replace(
      /<div id="notice" hidden>\s*<div id="notice-text"><\/div>\s*<button id="notice-launch"/,
      () => '<div id="notice" role="status"><div id="notice-text">Loading flight…</div><button id="notice-launch" hidden',
    )
    .replace(/<title>.*<\/title>/, () => `<title>${title}</title>`)
    .replace(
      /<script type="module" src="[^"]*"><\/script>/,
      () => `<script id="recording" type="text/plain">${data}</script>\n    <script type="module">${code}</script>`,
    );
}
