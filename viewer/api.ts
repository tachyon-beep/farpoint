import type { Recording, FramesView, StateView, SystemView, TelemetryView, ToolReply } from '../src/server/contract.ts';

/** Secret from the page address; the server decides what it opens. */
export const token = new URLSearchParams(location.search).get('token');
const auth: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};

/** The server refuses this viewer; the message says what to do about it. */
export class Refused extends Error {}
async function get<T>(url: string): Promise<T> {
  const r = await fetch(url, { headers: auth });
  if (r.status === 401)
    throw new Refused(
      token
        ? 'The server does not accept the token in this address. Every start of the server makes new tokens: open the viewer address it printed last.'
        : 'This is a divided session. Open the viewer address with the referee token, which the server printed when it started.',
    );
  if (r.status === 403) throw new Refused(((await r.json()) as { error: string }).error);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return (await r.json()) as T;
}

/** A page made from a flight log carries the flight itself and needs no server. */
const film = document.getElementById('recording')?.textContent;
export const recorded: Promise<Recording> | null = film
  ? new Response(
      new Blob([Uint8Array.from(atob(film), (c) => c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream('gzip')),
    ).json()
  : null;
let at = 0;
/** States of a recording not handed out yet. */
export const ahead = async (): Promise<number> => (recorded ? (await recorded).steps.length - at : 0);

export const getSystem = async (): Promise<SystemView> => (recorded ? (await recorded).system : get('/api/system'));
export async function getState(): Promise<StateView> {
  if (!recorded) return get('/api/state');
  const r = await recorded,
    s = r.steps[Math.min(at++, r.steps.length - 1)];
  return { ...s, vessels: s.vessels.map((i) => r.vessels[i]) };
}
export async function getFrames(since: number): Promise<FramesView> {
  if (!recorded) return get(`/api/frames?since=${since}`);
  const { frames, steps } = await recorded,
    end = steps[Math.min(at, steps.length) - 1].frameEnd;
  return { first: since, next: end, frames: frames.slice(since, end) };
}
export const getTelemetry = (vessel: string): Promise<TelemetryView> =>
  recorded ? Promise.reject(new Error('not recorded')) : get(`/api/telemetry?vessel=${encodeURIComponent(vessel)}`);

/** Calls a tool. Transport failures come back as a failed reply so callers handle one shape. */
export async function callTool(name: string, args: Record<string, unknown> = {}): Promise<ToolReply> {
  try {
    const r = await fetch('/api/tool', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...auth },
      body: JSON.stringify({ name, args }),
    });
    const text = await r.text();
    try {
      const reply = JSON.parse(text) as ToolReply | { error: string };
      return 'error' in reply ? { ok: false, text: reply.error } : reply;
    } catch {
      return { ok: false, text: text || `HTTP ${r.status}` };
    }
  } catch {
    return { ok: false, text: 'The server is not reachable.' };
  }
}
