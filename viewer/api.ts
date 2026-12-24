import type { FramesView, StateView, SystemView, TelemetryView, ToolReply } from '../src/server/contract.ts';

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
export const getSystem = (): Promise<SystemView> => get('/api/system');
export const getState = (): Promise<StateView> => get('/api/state');
export const getFrames = (since: number): Promise<FramesView> => get(`/api/frames?since=${since}`);
export const getTelemetry = (vessel: string): Promise<TelemetryView> => get(`/api/telemetry?vessel=${encodeURIComponent(vessel)}`);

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
